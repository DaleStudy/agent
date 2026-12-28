import { z } from "zod";
import type { Access, Insight } from "./github-insights";
import { graphClient } from "./github-user";
import { TaskError } from "./task-error";

const filter = z.string().trim().min(1).max(100).optional();
const input = z.strictObject({
  project: z.number().int().positive().max(2147483647),
  status: filter,
  assignee: filter,
  priority: filter,
  repo: filter,
  inactiveDays: z.number().int().nonnegative().max(36500).optional(),
});
const details = `number title closed updatedAt repository{name visibility owner{login}}
 assignees(first:30){nodes{login} pageInfo{hasNextPage}}`;
const query = `query($project:Int!,$cursor:String){
 organization(login:"DaleStudy"){projectV2(number:$project){
 statusField:field(name:"Status"){__typename}
 priorityField:field(name:"Priority"){__typename}
 items(first:50,after:$cursor){pageInfo{hasNextPage endCursor} nodes{
 isArchived
 status:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}
 priority:fieldValueByName(name:"Priority"){... on ProjectV2ItemFieldSingleSelectValue{name}}
 content{__typename ... on Issue{${details}} ... on PullRequest{${details}}}
 }}}}
}`;
const field = z.object({ __typename: z.string() }).nullable();
const value = z.object({ name: z.string().optional() }).nullable();
const board = z.object({
  statusField: field,
  priorityField: field,
  items: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    nodes: z.array(
      z
        .object({ isArchived: z.boolean(), content: z.unknown(), status: value, priority: value })
        .nullable(),
    ),
  }),
});
const content = z.object({
  __typename: z.enum(["PullRequest", "Issue"]),
  number: z.number().int().positive(),
  closed: z.boolean(),
  title: z.string(),
  updatedAt: z.iso.datetime(),
  repository: z.object({
    name: z.string(),
    visibility: z.string(),
    owner: z.object({ login: z.string() }),
  }),
  assignees: z.object({
    nodes: z.array(z.object({ login: z.string() })),
    pageInfo: z.object({ hasNextPage: z.boolean() }),
  }),
});
const select = { __typename: "ProjectV2SingleSelectField" };
const sample = {
  statusField: select,
  priorityField: select,
  items: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [
      {
        isArchived: false,
        status: { name: "Done" },
        priority: { name: "High" },
        content: {
          __typename: "PullRequest",
          number: 62,
          title: "공개 스레드 활동 조회 예시",
          closed: true,
          updatedAt: "2026-12-28T15:00:00Z",
          repository: { name: "agent", owner: { login: "DaleStudy" }, visibility: "PUBLIC" },
          assignees: { nodes: [{ login: "DaleSeo" }], pageInfo: { hasNextPage: false } },
        },
      },
    ],
  },
};
function matches(filter: string | undefined, label: string | undefined) {
  return !filter || filter.toLowerCase() === label?.toLowerCase();
}

export async function projectItems(access: Access, args: unknown): Promise<Insight> {
  const q = input.safeParse(args).data;
  if (!q) throw new TaskError("보드 번호와 필터를 확인해 주세요.");
  const read = graphClient(access.send);
  const allowed = new Set((await access.repos()).map((r) => r.name));
  const marker = access.preview ? "모의 자료 · " : "";
  const title = `${marker}DaleStudy 프로젝트 #${q.project}`;
  const source = {
    title,
    url: `https://github.com/orgs/DaleStudy/projects/${q.project}`,
    simulated: access.preview,
  };
  const notes = new Set<string>();
  const found = new Map<string, Insight["hits"][number] & { updated: string }>();
  let cursor: string | null = null;
  for (let page = 0; page < 5; page++) {
    let result: z.infer<typeof board>;
    try {
      const data = access.preview
        ? sample
        : (
            await read<{ organization: { projectV2: unknown } }>(query, {
              project: q.project,
              cursor,
            })
          ).organization.projectV2;
      result = board.parse(data);
    } catch {
      throw new TaskError("보드에 접근할 수 없어요. 번호와 프로젝트 조회 권한을 확인해 주세요.");
    }
    const { statusField, priorityField, items } = result;
    for (const [label, field] of [
      ["Status", statusField],
      ["Priority", priorityField],
    ] as const) {
      if (!field) notes.add(`${label} 필드 없음`);
      else if (field.__typename !== select.__typename) notes.add(`${label} 단일 선택 필드 아님`);
    }
    for (const row of items.nodes) {
      if (!row || row.isArchived) continue;
      const item = content.safeParse(row.content).data;
      if (item?.repository.visibility !== "PUBLIC" || item.repository.owner.login !== "DaleStudy")
        continue;
      const repo = item.repository.name;
      if (!allowed.has(repo) || !matches(q.repo, repo)) continue;
      const status = statusField?.__typename === select.__typename ? row.status?.name : undefined;
      const priority =
        priorityField?.__typename === select.__typename ? row.priority?.name : undefined;
      if (!matches(q.status, status) || !matches(q.priority, priority)) continue;
      if (item.assignees.pageInfo.hasNextPage) notes.add("담당자 일부만 조회");
      const names = item.assignees.nodes.map((a) => a.login);
      if (q.assignee && !names.some((n) => matches(q.assignee, n))) continue;
      if (q.inactiveDays && Date.parse(item.updatedAt) > Date.now() - q.inactiveDays * 86400000)
        continue;
      const pr = item.__typename === "PullRequest";
      const url = `https://github.com/DaleStudy/${repo}/${pr ? "pull" : "issues"}/${item.number}`;
      found.set(url, {
        updated: item.updatedAt,
        source: {
          url,
          title: `${marker}${repo} ${pr ? "PR" : "이슈"} #${item.number}`,
          simulated: access.preview,
        },
        text: [
          item.title.slice(0, 180),
          item.closed ? "닫힘" : "열림",
          statusField?.__typename === select.__typename && `상태 ${status ?? "미지정"}`,
          priorityField?.__typename === select.__typename && `우선순위 ${priority ?? "미지정"}`,
          `담당 ${names.join(", ") || "미지정"}`,
          `원문 최근 갱신 ${item.updatedAt}`,
        ]
          .filter(Boolean)
          .join(" · "),
      });
    }
    if (!items.pageInfo.hasNextPage) break;
    cursor = items.pageInfo.endCursor;
    if (!cursor || page === 4) {
      notes.add("일부만 조회");
      break;
    }
  }
  const rows = [...found.values()].sort((a, b) => a.updated.localeCompare(b.updated)).slice(0, 20);
  if (found.size > rows.length) notes.add("오래된 순으로 20건만 표시");
  const scope = [title, `공개 원문 ${rows.length}건 표시`, ...notes].join(" · ");
  return { scope, hits: [{ source, text: scope }, ...rows] };
}
