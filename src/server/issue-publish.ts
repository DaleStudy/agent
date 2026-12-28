import { type IssueProposal, issueBody } from "../protocol";

type Account = { token: string; login: string; id: string };
type Created = {
  number: number;
  node_id: string;
  title: string;
  body: string;
  user: { id: number };
  pull_request?: unknown;
};
type Send = (path: string, data?: unknown) => Promise<Response>;
const pause = (attempt: number) =>
  new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));

class Rejected extends Error {}
async function retry<T>(run: () => Promise<T>) {
  for (let n = 0; ; n++) {
    try {
      return await run();
    } catch (error) {
      if (n === 2 || error instanceof Rejected) throw error;
      await pause(n);
    }
  }
}
async function read<T>(send: Send, path: string) {
  const response = await send(path);
  if (!response.ok) {
    if (response.status < 500 && response.status !== 429) throw new Rejected();
    throw new Error();
  }
  return response.json<T>();
}

async function findCreated(send: Send, path: string, issue: IssueProposal, user: Account) {
  const query = new URLSearchParams({
    creator: user.login,
    state: "all",
    per_page: "100",
    sort: "created",
    direction: "desc",
  });
  return retry(async () => {
    const items = await read<Created[]>(send, `${path}?${query}`);
    const match = items.find(
      (i) =>
        !i.pull_request &&
        String(i.user?.id) === user.id &&
        i.title === issue.title &&
        i.body === issueBody(issue),
    );
    if (!match) throw new Error();
    return match;
  });
}

export async function publish(issue: IssueProposal, user: Account): Promise<IssueProposal> {
  const root = `repos/DaleStudy/${issue.repo}`;
  const path = `${root}/issues`;
  const send: Send = (path, data) =>
    fetch(`https://api.github.com/${path}`, {
      method: data ? "POST" : "GET",
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
      headers: {
        "User-Agent": "DaleStudy-agent",
        Authorization: `Bearer ${user.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: data ? JSON.stringify(data) : undefined,
    });
  let result = issue.result;
  let uncertain = issue.state === "uncertain" || issue.state === "publishing";
  try {
    const repo = await retry(() =>
      read<{ private: boolean; full_name: string; archived: boolean; has_issues: boolean }>(
        send,
        root,
      ),
    );
    if (
      repo.private !== false ||
      repo.archived ||
      !repo.has_issues ||
      repo.full_name !== `DaleStudy/${issue.repo}`
    )
      throw new Rejected();
    if (!result) {
      let created: Created | undefined;
      if (!uncertain) {
        uncertain = true;
        const response = await send(path, { title: issue.title, body: issueBody(issue) }).catch(
          () => null,
        );
        if (response?.status === 201)
          created = await response.json<Created>().catch(() => undefined);
        if (response && [400, 401, 403, 404, 410, 422].includes(response.status)) {
          uncertain = false;
          throw new Rejected();
        }
      }
      created ??= await findCreated(send, path, issue, user);
      if (
        !Number.isSafeInteger(created.number) ||
        !created.node_id ||
        String(created.user?.id) !== user.id
      )
        throw new Error();
      result = { number: created.number, node: created.node_id };
    }
    const node = result.node;
    if (issue.board) await retry(() => backlog(send, node));
    return { ...issue, result, state: "published", problem: undefined };
  } catch {
    if (result)
      return {
        ...issue,
        result,
        state: "board",
        problem:
          "이슈를 등록했지만 운영 보드 반영을 확인하지 못했어요. Projects 권한을 확인하고 보드만 다시 시도해 주세요.",
      };
    if (uncertain)
      return {
        ...issue,
        state: "uncertain",
        problem: "등록 결과가 불확실해요. 새로 등록하지 않고 GitHub에서 결과만 확인합니다.",
      };
    return {
      ...issue,
      state: "retry",
      problem: "저장소 공개 여부와 요청자 및 GitHub App의 이슈 권한을 확인해 주세요.",
    };
  }
}

interface BoardInfo {
  organization: {
    projectV2: {
      id: string;
      viewerCanUpdate: boolean;
      field: { id: string; options: { id: string; name: string }[] };
    };
  };
  node: {
    projectItems: {
      nodes: {
        id: string;
        project: { id: string };
        fieldValueByName: { optionId: string } | null;
      }[];
    };
  };
}

async function backlog(send: Send, content: string) {
  async function graphql<T>(query: string, variables: Record<string, string>) {
    const response = await send("graphql", { query, variables });
    if (!response.ok && response.status < 500 && response.status !== 429) throw new Rejected();
    const { data, errors } = await response.json<{ data: T; errors?: { type: string }[] }>();
    if (errors?.some((e) => ["FORBIDDEN", "NOT_FOUND", "UNPROCESSABLE"].includes(e.type)))
      throw new Rejected();
    if (!response.ok || !data || errors?.length) throw new Error();
    return data;
  }
  const data = await graphql<BoardInfo>(
    `query($content:ID!){
   organization(login:"DaleStudy"){projectV2(number:28){
    id viewerCanUpdate field(name:"Status"){... on ProjectV2SingleSelectField{id options{id name}}}
   }}
   node(id:$content){... on Issue{projectItems(first:100){nodes{
    id project{id} fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{optionId}}
   }}}}
 }`,
    { content },
  );
  const board = data.organization.projectV2;
  const option = board?.field?.options.find((o) => o.name === "Backlog")?.id;
  if (!board?.viewerCanUpdate || !option || !data.node) throw new Rejected();
  const project = board.id;
  const existing = data.node.projectItems.nodes.find((i) => i.project.id === project);
  if (existing?.fieldValueByName?.optionId === option) return;
  const item =
    existing?.id ??
    (
      await graphql<{ addProjectV2ItemById: { item: { id: string } } }>(
        `
 mutation($project:ID!,$content:ID!){
  addProjectV2ItemById(input:{projectId:$project,contentId:$content}){item{id}}
 }`,
        { project, content },
      )
    ).addProjectV2ItemById.item.id;
  const result = await graphql<{
    updateProjectV2ItemFieldValue: { projectV2Item: { id: string } };
  }>(
    `
 mutation($project:ID!,$item:ID!,$field:ID!,$option:String!){
  updateProjectV2ItemFieldValue(input:{projectId:$project,itemId:$item,fieldId:$field,value:{singleSelectOptionId:$option}}){projectV2Item{id}}
 }`,
    { project, item, field: board.field.id, option },
  );
  if (result.updateProjectV2ItemFieldValue.projectV2Item.id !== item) throw new Error();
}
