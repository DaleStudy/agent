import { expect, it, vi } from "vitest";
import { discordLink } from "../src/protocol";
import { githubInsights } from "../src/server/github-insights";
import { research } from "../src/server/research";

const repo = "agent";
const person = { login: "Reviewer", type: "User" };
const bot = { login: "ci[bot]", type: "Bot" };
const when = "2026-12-01T15:00:00Z";
const params = { repo, from: "2026-12-02", until: "2026-12-02" };
function setup(read: (path: string, data?: unknown) => unknown) {
  const send = vi.fn(async (path: string, data?: unknown) => {
    const result = read(path, data);
    return result instanceof Response ? result : Response.json(result);
  });
  return {
    send,
    call: githubInsights({ send, repos: async () => [{ name: repo }], preview: false }),
  };
}
it("includes issue, PR and inline comments in a Korean calendar day with only scoped links", async () => {
  const { call, send } = setup((path) => {
    if (path.includes("issues?"))
      return [
        { number: 1, user: person, title: "issue", created_at: when, updated_at: when },
        { number: 2, user: bot, title: "PR", pull_request: {}, created_at: when, updated_at: when },
      ];
    return [
      {
        id: 8,
        user: person,
        created_at: when,
        body: "comment",
        html_url: "https://other.test",
        issue_url: "https://api.github.com/repos/DaleStudy/agent/issues/1",
        pull_request_url: "https://api.github.com/repos/DaleStudy/agent/pulls/2",
      },
      {
        id: 9,
        user: person,
        created_at: "2026-12-02T15:00:00Z",
        body: "excluded",
        issue_url: "https://api.github.com/repos/DaleStudy/agent/issues/1",
      },
    ];
  });
  const answer = await call("list_activity", params);
  expect(answer.hits.map((h) => h.source.url).sort()).toEqual(
    ["issues/1", "issues/1#issuecomment-8", "pull/2", "pull/2#discussion_r8"]
      .map((s) => `https://github.com/DaleStudy/agent/${s}`)
      .sort(),
  );
  expect(JSON.stringify(answer)).toContain("봇");
  expect(JSON.stringify(answer)).not.toContain("excluded");
  expect(
    send.mock.calls.every(([path, body]) => path.startsWith("repos/DaleStudy/agent/") && !body),
  ).toBe(true);
});
it("counts repeated reviews per reviewer, separating bots and prior assignments from submissions", async () => {
  const { call } = setup((path) => {
    if (path.includes("timeline"))
      return [{ event: "review_requested", requested_reviewer: person }];
    if (path.includes("requested_reviewers"))
      return { users: [{ login: "waiting", type: "User" }], teams: [] };
    return [person, person, bot]
      .map((user, i) => ({ id: 10 + i, user, state: "COMMENTED", submitted_at: when }))
      .concat([
        { id: 99, user: { login: "pending", type: "User" }, state: "PENDING", submitted_at: when },
      ]);
  });
  const answer = await call("review_status", { repo, number: 62 });
  expect(answer.scope).toContain("배정");
  expect(answer.scope).toContain("waiting");
  expect(answer.scope).toContain("Reviewer");
  expect(answer.hits[0].text).toContain("Reviewer · 2회");
  expect(answer.hits[1].text).toContain("봇");
  expect(JSON.stringify(answer)).not.toContain("pending");
});
it("fails closed for unlisted repositories and reports unavailable review history", async () => {
  const { send, call } = setup(() => new Response(null, { status: 403 }));
  await expect(call("list_activity", { repo: "private" })).rejects.toThrow();
  await expect(call("review_status", { repo, number: -1 })).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  const answer = await call("review_status", { repo, number: 62 });
  expect(answer.scope).toContain("확인 불가");
  expect(answer.scope).not.toContain("미참여자");
});

const pageInfo = { hasNextPage: false, endCursor: null };
const field = { __typename: "ProjectV2SingleSelectField" };
const content = {
  __typename: "PullRequest",
  title: "public change",
  number: 62,
  closed: false,
  updatedAt: when,
  repository: { name: repo, visibility: "PUBLIC", owner: { login: "DaleStudy" } },
  assignees: { nodes: [person], pageInfo },
};
const card = {
  isArchived: false,
  status: { name: "In Progress" },
  priority: { name: "P1" },
  content,
};
function board(
  nodes: unknown[],
  priorityField: unknown = field,
  more: { hasNextPage: boolean; endCursor: string | null } = pageInfo,
) {
  return {
    data: {
      organization: {
        projectV2: { statusField: field, priorityField, items: { nodes, pageInfo: more } },
      },
    },
  };
}
it("reads board pages with filters, excluding drafts, private, foreign and archived items", async () => {
  const { send, call } = setup((path, data) => {
    expect(path).toBe("graphql");
    const { query, variables } = data as {
      query: string;
      variables: { project: number; cursor: string | null };
    };
    expect(query).not.toContain("mutation");
    expect(variables.project).toBe(18);
    if (variables.cursor === "next") return board([card]);
    const hidden = { ...content, title: "HIDDEN" };
    return board(
      [
        null,
        { ...card, content: null },
        { ...card, content: { __typename: "DraftIssue" } },
        { ...card, isArchived: true, content: hidden },
        {
          ...card,
          content: { ...hidden, repository: { ...content.repository, visibility: "PRIVATE" } },
        },
        {
          ...card,
          content: {
            ...hidden,
            repository: { ...content.repository, owner: { login: "foreign" } },
          },
        },
        { ...card, content: hidden, priority: { name: "P2" } },
      ],
      field,
      { hasNextPage: true, endCursor: "next" },
    );
  });
  const answer = await call("project_items", {
    project: 18,
    status: "in progress",
    assignee: "reviewer",
    priority: "P1",
    repo,
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(answer)).not.toContain("HIDDEN");
  expect(
    answer.hits.some((h) => h.source.url.endsWith("/agent/pull/62") && h.text.includes(when)),
  ).toBe(true);
  expect(answer.hits.some((h) => h.source.url.endsWith("/projects/18"))).toBe(true);
});
it("distinguishes absent board fields, unset values and permission failures", async () => {
  const args = { project: 28 };
  const missing = setup(() => board([card], null));
  expect((await missing.call("project_items", { ...args, priority: "P1" })).scope).toContain(
    "필드 없음",
  );
  expect(
    JSON.stringify(
      await setup(() => board([{ ...card, priority: null }])).call("project_items", args),
    ),
  ).toContain("미지정");
  await expect(
    setup(() => ({ errors: [{ type: "FORBIDDEN" }] })).call("project_items", args),
  ).rejects.toThrow("접근");
});

const catalog = [
  { name: repo, private: false, owner: { login: "DaleStudy" }, default_branch: "main" },
];
function chat(text: string, results: unknown[], preview = false) {
  const run = vi.fn(async () => {
    const result = results.shift();
    return {
      response: typeof result === "string" ? result : JSON.stringify(result),
      usage: { neurons: 1 },
    };
  });
  const step = vi.fn();
  const githubRead = vi.fn(async (path: string) => {
    if (path === "graphql") return Response.json(board([card]));
    if (path.includes("requested_reviewers")) return Response.json({ users: [person], teams: [] });
    return Response.json([]);
  });
  const ask = () =>
    research(
      { run } as unknown as Ai,
      [{ role: "user", id: "q", text, sources: [] }],
      step,
      new AbortController().signal,
      undefined,
      preview,
      undefined,
      undefined,
      undefined,
      { catalog, githubRead },
    );
  return { ask, step, githubRead, run };
}
it("compares board items with review requests in one answer without Discord access", async () => {
  const { ask, step, githubRead, run } = chat("DaleUI 보드의 PR과 리뷰 배정을 대조해 줘", [
    { intent: "github" },
    { name: "project_items", arguments: { project: 18 } },
    { name: "review_status", arguments: { repo, number: 62 } },
    "확인 [1] [2]",
  ]);
  const result = await ask();
  expect(result.text).toContain("확인 [1] [2]");
  expect(result.sources).toHaveLength(2);
  expect(githubRead).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(step.mock.calls)).not.toContain("Discord");
  expect(JSON.stringify(run.mock.calls.at(-1))).toContain("Reviewer");
});
it("keeps preview boards and signup verdicts isolated from live APIs", async () => {
  const board = chat(
    "운영 프로젝트의 최근 항목",
    [{ intent: "github" }, { name: "project_items", arguments: { project: 28 } }, "결과 [1]"],
    true,
  );
  expect((await board.ask()).sources.every((s) => s.simulated)).toBe(true);
  expect(board.githubRead).not.toHaveBeenCalled();
  const signup = chat(`${discordLink("100000000000000019")} 이 신청자의 팀 가입 자격은?`, [], true);
  expect((await signup.ask()).text).toContain("모의 자료");
  expect(signup.run).not.toHaveBeenCalled();
  expect(signup.githubRead).not.toHaveBeenCalled();
});

it("preserves filters and marks incomplete activity when a source is unavailable", async () => {
  const { call } = setup((path) =>
    path.includes("pulls")
      ? new Response(null, { status: 403 })
      : [1, 2].map((n) => ({
          id: n,
          user: person,
          created_at: when,
          issue_url: `https://api.github.com/repos/DaleStudy/agent/issues/${n}`,
        })),
  );
  const answer = await call("list_activity", {
    ...params,
    kind: "comment",
    author: "reviewer",
    number: 2,
  });
  expect(answer.hits).toHaveLength(1);
  expect(answer.hits[0].source.url).toContain("issues/2");
  expect(answer.scope).toContain("확인 불가");
  await expect(call("list_activity", { ...params, until: "2026-12-01" })).rejects.toThrow("시작일");
});
it("honors inactivity and assignee filters and excludes inaccessible projects", async () => {
  const { call } = setup(() => board([card]));
  for (const filter of [
    { inactiveDays: 36500 },
    { assignee: "other" },
    { status: "Done" },
    { priority: "Low" },
  ]) {
    const answer = await call("project_items", { project: 18, ...filter });
    expect(answer.hits.map((h) => h.source.url)).toEqual([
      "https://github.com/orgs/DaleStudy/projects/18",
    ]);
  }
  await expect(
    setup(() => ({ data: { organization: { projectV2: null } } })).call("project_items", {
      project: 18,
    }),
  ).rejects.toThrow("접근");
});
it("routes a time-bounded activity request even when the planner chooses a recent repository snapshot", async () => {
  const { ask, step } = chat(
    "DaleStudy/agent의 지난 7일간 이슈와 PR, 댓글 활동을 원문과 함께 정리해 줘.",
    [[{ repo, recent: true }], { name: "list_activity", arguments: { repo } }, "활동 확인 완료"],
  );
  await ask();
  expect(step).toHaveBeenCalledWith("GitHub · list_activity");
});
it("runs the trailing read-only tool after a model preamble instead of displaying JSON", async () => {
  const { ask, step } = chat(
    "DaleStudy/agent PR #62에서 리뷰를 요청받은 사람과 실제 리뷰를 제출한 사람을 비교해 줘.",
    [
      [{ repo, issues: [62] }],
      '먼저 조회하겠습니다.\n\n{"name":"review_status","arguments":{"repo":"agent","number":62}}',
      "배정 확인 [1]",
    ],
  );
  const result = await ask();
  expect(step).toHaveBeenCalledWith("GitHub · review_status");
  expect(result.text).not.toContain("arguments");
  expect(result.text).toContain("Reviewer");
});
it("summarizes all observed types and keeps a source for each in a busy week", async () => {
  const { call } = setup((path) => {
    if (path.includes("/issues?"))
      return Array.from({ length: 25 }, (_, index) => ({
        number: index + 1,
        title: "Issue",
        user: person,
        created_at: when,
        updated_at: when,
        pull_request: index === 24 ? {} : undefined,
      }));
    if (path.includes("/pulls/")) return [];
    return [
      {
        id: 8,
        user: person,
        created_at: when,
        body: "note",
        issue_url: "https://api.github.com/repos/DaleStudy/agent/issues/1",
      },
    ];
  });
  const result = await call("list_activity", params);
  expect(result.scope).toContain("이슈 24건");
  expect(result.scope).toContain("PR 1건");
  expect(result.scope).toContain("댓글 1건");
  expect(result.hits).toHaveLength(20);
  expect(result.hits.some((h) => h.source.url.endsWith("pull/25"))).toBe(true);
  expect(result.hits.some((h) => h.source.url.includes("issuecomment"))).toBe(true);
});
