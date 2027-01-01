import { Buffer } from "node:buffer";
import { z } from "zod";
import type { IssueProposal } from "../protocol";
import { type Account, githubAs, graphClient, Rejected, retry } from "./github-user";
import { type CodeContext, loadPatch } from "./pull";

export const disclosure =
  "이 PR은 [DaleStudy Agent](https://agent.dalestudy.com)로 작성했고, 요청자가 최종안을 검토하고 승인했어요.";

const schema = z.strictObject({
  message: z.string(),
  revision: z.string(),
  action: z.enum(["review", "approve", "cancel", "check", "retry"]),
});
export async function decidePull(
  issue: IssueProposal,
  updated: number,
  body: unknown,
  user: Account | null,
  storage: Pick<CodeContext, "bucket" | "session">,
  transition: (from: IssueProposal, to: IssueProposal) => Promise<boolean>,
) {
  const request = schema.safeParse(body);
  const pull = issue.pull;
  if (
    !request.success ||
    !pull ||
    !issue.title ||
    !issue.body ||
    request.data.revision !== issue.revision
  )
    return;
  const { action } = request.data;
  const save = async (state: IssueProposal["state"]) =>
    transition(issue, { ...issue, state, revision: crypto.randomUUID() });
  if (action === "cancel" && ["draft", "ready", "retry"].includes(issue.state)) {
    if (await save("cancelled")) return "PR 작업 취소";
    return;
  }
  if (action === "review" && issue.state === "draft") {
    if (await save("ready")) return "변경 규모 확인";
    return;
  }
  if (
    !(
      (action === "approve" && issue.state === "ready") ||
      (action === "retry" && issue.state === "retry") ||
      (action === "check" && issue.state === "publishing" && Date.now() - updated > 120000)
    )
  )
    return;
  const claimed: IssueProposal = {
    ...issue,
    state: "publishing",
    revision: crypto.randomUUID(),
    marker: issue.marker ?? crypto.randomUUID(),
    problem: undefined,
  };
  if (!(await transition(issue, claimed))) return;
  try {
    const saved = await loadPatch(storage.bucket, storage.session, issue.repo, pull);
    if (!saved.files.length) throw new Error();
    const result = user ? await publishPull(claimed, user, saved.files) : pull;
    if (
      await transition(claimed, { ...claimed, state: "published", simulated: !user, pull: result })
    )
      return user ? "PR 반영 완료" : "PR 모의 실행 완료";
  } catch {
    if (
      await transition(claimed, {
        ...claimed,
        state: "retry",
        problem:
          "브랜치 상태와 저장소 권한을 확인해 주세요. 재시도 시 기존 커밋과 PR부터 확인합니다.",
      })
    )
      return "PR 반영 확인 필요";
  }
}

type RemotePR = {
  number: number;
  state: string;
  headRefName: string;
  headRefOid: string;
  headRepository: { id: string } | null;
  baseRefName: string;
  author: { login: string } | null;
};
type Repository = {
  id: string;
  isPrivate: boolean;
  isArchived: boolean;
  nameWithOwner: string;
  defaultBranchRef: { name: string; target: { oid: string } };
  ref: { target: { oid: string; message: string; parents: { nodes: { oid: string }[] } } } | null;
  pullRequests: { nodes: RemotePR[] };
};
async function publishPull(
  issue: IssueProposal,
  user: Account,
  files: { path: string; content: string }[],
) {
  const pull = issue.pull;
  if (
    !pull ||
    !issue.marker ||
    !issue.title ||
    !issue.body ||
    !/^agent\/[a-f0-9-]{36}$/.test(pull.branch) ||
    pull.branch === pull.base
  )
    throw new Rejected();
  const graph = graphClient(githubAs(user));
  const name = `DaleStudy/${issue.repo}`;
  const ref = `refs/heads/${pull.branch}`;
  const trailer = `Agent-Revision: ${issue.marker}`;
  // 승인 뒤에 게시하므로 요청자가 검토했다는 문구가 사실이 된다
  const prBody = `${(issue.body ?? "").trimEnd()}\n\n${disclosure}`;
  const read = async () => {
    const { repository: r } = await graph<{ repository: Repository | null }>(
      `query Branch($repo:String!,$ref:String!,$branch:String!){
 repository(owner:"DaleStudy",name:$repo){
 id isPrivate isArchived nameWithOwner defaultBranchRef{name target{oid}}
 ref(qualifiedName:$ref){target{... on Commit{oid message parents(first:1){nodes{oid}}}}}
 pullRequests(headRefName:$branch,last:10){nodes{number state headRefName headRefOid headRepository{id} baseRefName author{login}}}
 }}`,
      { repo: issue.repo, ref, branch: pull.branch },
    );
    if (
      r?.isPrivate !== false ||
      r.isArchived ||
      r.nameWithOwner !== name ||
      r.defaultBranchRef.name !== pull.base
    )
      throw new Rejected();
    const tip = r.ref?.target;
    const applied =
      tip?.parents.nodes[0]?.oid === pull.sha && tip.message.trimEnd().endsWith(`\n${trailer}`);
    const pr = r.pullRequests.nodes.find(
      (p) => p.headRepository?.id === r.id && p.headRefName === pull.branch,
    );
    if (
      (tip && tip.oid !== pull.sha && !applied) ||
      (pull.followup && (!pr || pr.number !== pull.number)) ||
      (pr &&
        (pr.state !== "OPEN" ||
          pr.baseRefName !== pull.base ||
          pr.author?.login !== user.login ||
          pr.headRefOid !== tip?.oid ||
          (!pull.followup && !applied)))
    )
      throw new Rejected();
    if (!pull.followup && !applied && r.defaultBranchRef.target.oid !== pull.sha)
      throw new Rejected();
    return { id: r.id, tip, applied, pr };
  };
  return retry(async () => {
    let remote = await read();
    if (!remote.tip) {
      if (pull.followup) throw new Rejected();
      await graph(`mutation WorkBranch($input:CreateRefInput!){createRef(input:$input){ref{id}}}`, {
        input: { repositoryId: remote.id, name: ref, oid: pull.sha },
      });
      remote = await read();
    }
    if (!remote.applied) {
      if (remote.tip?.oid !== pull.sha) throw new Rejected();
      await graph(
        `mutation Push($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}`,
        {
          input: {
            branch: { repositoryNameWithOwner: name, branchName: pull.branch },
            expectedHeadOid: pull.sha,
            message: { headline: issue.title, body: trailer },
            fileChanges: {
              additions: files.map(({ path, content }) => ({
                path,
                contents: Buffer.from(content, "utf8").toString("base64"),
              })),
            },
          },
        },
      );
      remote = await read();
    }
    if (!remote.applied) throw new Error();
    if (!remote.pr && !pull.followup) {
      await graph(
        `mutation OpenPull($input:CreatePullRequestInput!){createPullRequest(input:$input){pullRequest{number}}}`,
        {
          input: {
            repositoryId: remote.id,
            baseRefName: pull.base,
            headRefName: pull.branch,
            title: issue.title,
            body: prBody,
            draft: false,
          },
        },
      );
      remote = await read();
    }
    if (!remote.pr || !remote.tip || !remote.applied) throw new Error();
    return { ...pull, number: remote.pr.number, head: remote.tip.oid };
  });
}
