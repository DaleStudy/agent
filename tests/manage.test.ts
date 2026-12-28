import { afterEach, expect, it, vi } from "vitest";
import { research } from "../src/server/research";

const original = {
  title: "오래된 안내",
  number: 17,
  node_id: "I17",
  body: "기존 안내",
  state: "open",
  state_reason: null,
  updated_at: "2025-01-10T00:00:00Z",
  repository_url: "https://api.github.com/repos/DaleStudy/skills",
};
afterEach(() => vi.unstubAllGlobals());
function fixtures(plan: unknown, items: unknown[], drafts: unknown[] = []) {
  const read = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method !== "GET") throw new Error("unexpected write");
    if (url.includes("/orgs/"))
      return Response.json(
        ["skills", "agent"].map((name) => ({
          name,
          owner: { login: "DaleStudy" },
          default_branch: "main",
          private: false,
        })),
      );
    if (url.includes("/search/issues")) return Response.json({ items });
    return Response.json(items[0]);
  });
  vi.stubGlobal("fetch", read);
  const run = vi
    .fn()
    .mockResolvedValueOnce({ response: JSON.stringify(plan) })
    .mockResolvedValueOnce({ response: JSON.stringify(drafts) });
  const ask = (text: string) =>
    research(
      { run } as unknown as Ai,
      [{ id: "q", text, role: "user", sources: [] }],
      vi.fn(),
      new AbortController().signal,
    );
  return { ask, read, run };
}

it("prepares only inactive public issues, not private results, PRs or recently updated items", async () => {
  const { ask, read } = fixtures({ intent: "manage", action: "close", repo: "skills", months: 6 }, [
    original,
    { ...original, number: 18, pull_request: {} },
    { ...original, number: 19, repository_url: "https://api.github.com/repos/DaleStudy/private" },
    { ...original, number: 20, updated_at: new Date().toISOString() },
  ]);
  const { issue } = await ask("DaleStudy/skills의 6개월 이상 활동 없는 이슈 정리 후보를 찾아 줘");
  expect(issue?.state).toBe("draft");
  expect(issue?.changes).toMatchObject([
    {
      number: 17,
      repo: "skills",
      updated: original.updated_at,
      patch: { kind: "close", reason: "NOT_PLANNED" },
    },
  ]);
  expect(decodeURIComponent(read.mock.calls[1][0])).toContain("updated:<=");
});
it.each([
  [
    "edit",
    "DaleStudy/skills #17 제목을 바꿔 줘",
    { title: "새 안내" },
    { kind: "edit", title: "새 안내", body: "기존 안내" },
  ],
  [
    "comment",
    "DaleStudy/skills #17에 댓글을 남겨 줘",
    { comment: "확인했어요." },
    { kind: "comment", comment: "확인했어요." },
  ],
  [
    "close",
    "DaleStudy/skills #17을 #3 중복으로 닫아 줘. 댓글 없이",
    { reason: "DUPLICATE", duplicate: 3 },
    { kind: "close", reason: "DUPLICATE", duplicate: 3, comment: "" },
  ],
  ["reopen", "DaleStudy/skills #17 다시 열어 줘", {}, { kind: "reopen" }],
] as const)(
  "prepares %s with the original issue and exact proposed change",
  async (action, text, patch, expected) => {
    const { ask } = fixtures(
      { intent: "manage", action, repo: "skills", numbers: [17] },
      [
        {
          ...original,
          ...(action === "reopen" ? { state: "closed", state_reason: "completed" } : {}),
        },
      ],
      [{ index: 0, why: "근거", ...patch }],
    );
    const { issue } = await ask(text);
    expect(issue?.changes?.[0]).toMatchObject({
      title: original.title,
      body: original.body,
      patch: expected,
    });
    if (action === "reopen") expect(issue?.changes?.[0].reason).toBe("COMPLETED");
  },
);
it("does not convert a request to delete into an editable change", async () => {
  const { ask } = fixtures({ intent: "manage", action: "delete" }, []);
  expect((await ask("DaleStudy/skills #17 삭제해 줘")).issue).toBeUndefined();
});

it("keeps the requested issue and verbatim quoted comment even when the model picks another number", async () => {
  const { ask, read, run } = fixtures(
    { intent: "manage", action: "comment", repo: "skills", numbers: [43] },
    [original],
    [{ index: 0, comment: "다른 문장" }],
  );
  const { issue } = await ask('DaleStudy/skills#17에 "검토 감사합니다."라고 댓글을 달아 줘');
  expect(issue?.changes?.[0].patch).toEqual({ kind: "comment", comment: "검토 감사합니다." });
  expect(read.mock.calls.at(-1)?.[0]).toMatch(/issues\/17$/);
  expect(run).toHaveBeenCalledTimes(1);
});
it("does not treat the canonical issue as another issue to close", async () => {
  const { ask, read } = fixtures(
    { intent: "manage", action: "close", repo: "skills", numbers: [17, 3] },
    [original],
    [{ index: 0, reason: "COMPLETED" }],
  );
  const { issue } = await ask("DaleStudy/skills #17을 #3의 중복으로 닫아 줘");
  expect(issue?.changes?.[0].patch).toMatchObject({
    kind: "close",
    reason: "DUPLICATE",
    duplicate: 3,
  });
  expect(read.mock.calls.filter(([url]) => url.includes("/issues/"))).toHaveLength(1);
});
