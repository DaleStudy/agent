import type { Change } from "../protocol";
import { type Account, githubAs, graphClient, Rejected, retry } from "./github-user";

type Graph = ReturnType<typeof graphClient>;
type Note = { id: string; url: string; body: string; author: { login: string } | null };
type Snapshot = {
  id: string;
  number: number;
  title: string;
  body: string;
  state: string;
  stateReason: string | null;
  updatedAt: string;
  comments: { nodes: Note[] };
};
type Repository = {
  isPrivate: boolean;
  isArchived: boolean;
  hasIssuesEnabled: boolean;
  nameWithOwner: string;
  issue: Snapshot | null;
};
const stale = "검토한 뒤 이슈가 변경됐어요. 최신 내용으로 다시 검토해 주세요.";
const unknown = "반영 여부를 확인할 수 없어요. 다시 시도하면 결과만 먼저 확인합니다.";

async function snapshot(graph: Graph, repo: string, number: number) {
  const { repository: r } = await graph<{ repository: Repository | null }>(
    `query ReadIssue($repo:String!,$number:Int!){
 repository(owner:"DaleStudy",name:$repo){isPrivate isArchived hasIssuesEnabled nameWithOwner
 issue(number:$number){id number title body state stateReason updatedAt comments(last:20){nodes{id url body author{login}}}}}
 }`,
    { repo, number },
  );
  if (
    r?.isPrivate !== false ||
    r.isArchived ||
    !r.hasIssuesEnabled ||
    r.nameWithOwner !== `DaleStudy/${repo}` ||
    r.issue?.number !== number
  )
    throw new Rejected("공개 저장소와 이슈 접근 권한을 확인해 주세요.");
  return r.issue;
}
function verify(item: Change, current: Snapshot) {
  if (
    current.id !== item.node ||
    current.title !== item.title ||
    current.body !== item.body ||
    current.state !== item.state.toUpperCase() ||
    (item.commented
      ? current.comments.nodes.at(-1)?.url !== item.commented
      : current.updatedAt !== item.updated)
  )
    throw new Rejected(stale);
}

async function changeIssue(graph: Graph, item: Change, duplicateIssueId?: string) {
  const { patch: p, node: issueId } = item;
  if (p.kind === "close") {
    const result = await graph<{ closeIssue: { issue: Snapshot } }>(
      `mutation Close($input:CloseIssueInput!){closeIssue(input:$input){issue{id state stateReason}}}`,
      { input: { issueId, stateReason: p.reason, duplicateIssueId } },
    );
    return result.closeIssue.issue;
  }
  if (p.kind === "reopen") {
    const result = await graph<{ reopenIssue: { issue: Snapshot } }>(
      `mutation Reopen($input:ReopenIssueInput!){reopenIssue(input:$input){issue{id state}}}`,
      { input: { issueId } },
    );
    return result.reopenIssue.issue;
  }
  if (p.kind !== "edit") throw new Rejected();
  const result = await graph<{ updateIssue: { issue: Snapshot } }>(
    `mutation Edit($input:UpdateIssueInput!){updateIssue(input:$input){issue{id title body}}}`,
    {
      input: {
        id: issueId,
        ...(p.title === item.title ? {} : { title: p.title }),
        ...(p.body === item.body ? {} : { body: p.body }),
      },
    },
  );
  return result.updateIssue.issue;
}

function applied(item: Change, row: Snapshot) {
  const p = item.patch;
  if (row.id !== item.node) return false;
  if (p.kind === "close") return row.state === "CLOSED" && row.stateReason === p.reason;
  if (p.kind === "reopen") return row.state === "OPEN";
  return p.kind === "edit" && row.title === p.title && row.body === p.body;
}

async function execute(graph: Graph, item: Change, user: Account, save: () => Promise<void>) {
  const p = item.patch;
  const comment = "comment" in p ? p.comment : "";
  const load = () => snapshot(graph, item.repo, item.number);
  async function reconcile() {
    await retry(async () => {
      const current = await load();
      if (current.id !== item.node) throw new Rejected(stale);
      if (item.pending?.step === "comment") {
        const notes = current.comments.nodes;
        const last = item.pending.last;
        const offset = last ? notes.findIndex((n) => n.id === last) + 1 : 0;
        if (last && !offset) throw new Error();
        const found = notes
          .slice(offset)
          .find((n) => n.body === comment && n.author?.login === user.login);
        if (!found) throw new Error();
        item.commented = found.url;
      } else {
        if (!applied(item, current)) throw new Error();
        item.done = true;
      }
      delete item.pending;
    });
  }
  if (item.pending) await reconcile();
  if (item.done) return;
  let duplicateIssueId: string | undefined;
  if (p.kind === "close" && p.reason === "DUPLICATE" && p.duplicate) {
    const number = p.duplicate;
    const original = await retry(() => snapshot(graph, item.repo, number));
    duplicateIssueId = original.id;
  }
  if (comment && !item.commented) {
    const current = await retry(load);
    verify(item, current);
    item.pending = { step: "comment", last: current.comments.nodes.at(-1)?.id };
    await save();
    try {
      const result = await graph<{ addComment: { commentEdge: { node: Note } } }>(
        `mutation Comment($input:AddCommentInput!){addComment(input:$input){commentEdge{node{id url}}}}`,
        { input: { subjectId: item.node, body: comment } },
      );
      item.commented = result.addComment.commentEdge.node.url;
      if (!item.commented) throw new Error();
      delete item.pending;
    } catch (e) {
      if (e instanceof Rejected) {
        delete item.pending;
        throw e;
      }
      await reconcile();
    }
    await save();
  }
  if (p.kind === "comment") {
    item.done = true;
    return;
  }
  const current = await retry(load);
  verify(item, current);
  item.pending = { step: "change" };
  await save();
  try {
    if (!applied(item, await changeIssue(graph, item, duplicateIssueId))) throw new Error();
    item.done = true;
    delete item.pending;
  } catch (e) {
    if (e instanceof Rejected) {
      delete item.pending;
      throw e;
    }
    await reconcile();
  }
}

export async function applyChanges(
  changes: Change[],
  user: Account | null,
  checkpoint: (items: Change[]) => Promise<void>,
) {
  const items = structuredClone(changes);
  const graph = user ? graphClient(githubAs(user)) : null;
  class LostClaim extends Error {}
  const save = () =>
    checkpoint(structuredClone(items)).catch(() => {
      throw new LostClaim("작업 상태가 변경됐어요.");
    });
  for (const item of items) {
    if (!item.selected || item.done) continue;
    delete item.problem;
    if (!user || !graph) {
      item.done = true;
      continue;
    }
    try {
      await execute(graph, item, user, save);
    } catch (error) {
      if (error instanceof LostClaim) throw error;

      item.problem = item.pending
        ? unknown
        : error instanceof Rejected && error.message
          ? error.message
          : "대상 이슈와 GitHub 권한을 확인하고 다시 시도해 주세요.";
    }
    await save();
  }
  return items;
}
