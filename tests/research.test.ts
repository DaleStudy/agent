import { afterEach, expect, it, vi } from "vitest";
import { MAX_NEURONS } from "../src/protocol";
import { research } from "../src/server/research";

const question = {
  id: "1",
  role: "user" as const,
  text: "커피챗 매칭과 일정 조율은 어떻게 해?",
  sources: [],
};
const signal = new AbortController().signal;
const catalog = [
  { name: "coffee", private: false, owner: { login: "DaleStudy" }, default_branch: "main" },
  { name: "schedule", private: false, owner: { login: "DaleStudy" }, default_branch: "main" },
  { name: "secret", private: true, owner: { login: "DaleStudy" } },
  { name: "other", private: false, owner: { login: "elsewhere" } },
];
function completion(content: string, neurons?: number) {
  return { choices: [{ message: { content } }], usage: { neurons } };
}
function github() {
  const read = vi.fn(async (url: string, _init: RequestInit) => {
    if (url.includes("/orgs/")) return Response.json(catalog);
    if (url.includes("/git/trees/"))
      return Response.json({
        tree: [
          { type: "blob", path: "match/matcher.ts", size: 7837 },
          { type: "blob", path: "src/content/docs/how-matching-works.md", size: 3000 },
          { type: "blob", path: "../../outside", size: 100 },
        ],
      });
    if (url.endsWith("/issues/42"))
      return Response.json({
        number: 42,
        title: "schedule link",
        body: "new link",
        pull_request: {},
      });
    if (url.endsWith("/matcher.ts")) return new Response("calculatePairScore");
    if (url.endsWith(".md")) return new Response("매칭 규칙");
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", read);
  return read;
}
afterEach(() => vi.unstubAllGlobals());

it("grounds the answer in anonymous reads across repositories and retains only observed sources", async () => {
  const read = github();
  const plan = [
    { repo: "coffee", terms: ["match"] },
    { repo: "schedule", issues: [42] },
  ];
  const run = vi
    .fn()
    .mockResolvedValueOnce(completion(JSON.stringify(plan), 12.3))
    .mockResolvedValueOnce(completion("답변 [1]", 34.2));
  const step = vi.fn();
  const result = await research({ run } as unknown as Ai, [question], step, signal);
  expect(result.neurons).toBe(47);
  expect(result.text).toBe("답변 [1]");
  const sources = result.sources.map((s) => s.url);
  expect(sources).toContain("https://github.com/DaleStudy/coffee/blob/main/match/matcher.ts");
  expect(sources).toContain(
    "https://github.com/DaleStudy/coffee/blob/main/src/content/docs/how-matching-works.md",
  );
  expect(sources).toContain("https://github.com/DaleStudy/schedule/pull/42");
  for (const [url, init] of read.mock.calls) {
    expect(new URL(url).hostname).toMatch(/^(api\.github\.com|raw\.githubusercontent\.com)$/);
    expect(url).not.toContain("outside");
    expect(init.redirect).toBe("manual");
    expect(init.method ?? "GET").toBe("GET");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    expect(init.signal).toBe(signal);
  }
  expect(run).toHaveBeenCalledTimes(2);
  for (const [i, [model, input, options]] of run.mock.calls.entries()) {
    expect(model).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
    expect(options.signal).toBe(signal);
    const prompt = JSON.stringify(input.messages);
    expect(prompt).toContain(question.text);
    expect(prompt).not.toContain("secret");
    if (i === 1)
      for (const excerpt of ["calculatePairScore", "매칭 규칙", "new link"])
        expect(prompt).toContain(excerpt);
  }
  expect(JSON.stringify(step.mock.calls)).not.toContain(question.text);
  expect(JSON.stringify(step.mock.calls)).not.toContain("답변 [1]");
});

it.each([
  ["secret", "other"],
  ["../bad", "https://example.org"],
])("ignores unauthorized targets %s and %s", async (first, second) => {
  const read = github();
  const plan = [first, second].map((repo) => ({ repo }));
  const run = vi.fn().mockResolvedValue(completion(JSON.stringify(plan), 2));
  const result = await research({ run } as unknown as Ai, [question], vi.fn(), signal);
  expect(result.sources).toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(1);
  expect(result.neurons).toBe(2);
});

it("reserves the maximum when usage is unavailable", async () => {
  github();
  const run = vi.fn().mockResolvedValue(completion("[]"));
  expect((await research({ run } as unknown as Ai, [question], vi.fn(), signal)).neurons).toBe(
    MAX_NEURONS,
  );
});

it("stops before reading when aborted", async () => {
  const read = github();
  await expect(research({} as Ai, [question], vi.fn(), AbortSignal.abort())).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});

it("keeps the latest context under the byte cap without exceeding the reservation on missing usage", async () => {
  github();
  const run = vi
    .fn()
    .mockResolvedValueOnce(completion('[{"repo":"coffee","terms":["match"]}]'))
    .mockResolvedValueOnce(completion("매칭 [1]", 10));
  const history = [
    { ...question, text: "한".repeat(3000) },
    { ...question, text: "바로 이전 요청" },
    { ...question, text: `${"x".repeat(3997)}끝` },
  ];
  const result = await research({ run } as unknown as Ai, history, vi.fn(), signal);
  expect(result.neurons).toBe(MAX_NEURONS);
  for (const [index, [, input]] of run.mock.calls.entries()) {
    const text = input.messages.map((message: { content: string }) => message.content).join("");
    expect(text).toContain("바로 이전 요청");
    expect(text).toContain(history[2].text);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(index === 0 ? 12000 : 32000);
    expect(input.max_completion_tokens).toBe(index === 0 ? 300 : 1200);
  }
});

it("retries transient GitHub reads twice without repeating a model call", async () => {
  const read = github()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }));
  const run = vi.fn().mockResolvedValue(completion("[]", 1));
  await research({ run } as unknown as Ai, [question], vi.fn(), signal);
  expect(read).toHaveBeenCalledTimes(3);
  expect(run).toHaveBeenCalledTimes(1);
});

it("does not continue a cancelled plan even if the binding returns", async () => {
  const read = github();
  const controller = new AbortController();
  const run = vi.fn(async () => {
    controller.abort();
    return completion('[{"repo":"coffee","terms":["match"]}]', 2);
  });
  await expect(
    research({ run } as unknown as Ai, [question], vi.fn(), controller.signal),
  ).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(1);
});

it("reserves context for both repositories' guides despite long files and an issue-only plan", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/orgs/")) return Response.json(catalog);
    if (url.includes("/git/trees/"))
      return Response.json({
        tree: ["AGENTS.md", ".github/CONTRIBUTING.md", "match.ts", "match.md"].map((path) => ({
          type: "blob",
          size: 20000,
          path,
        })),
      });
    if (url.endsWith("/issues/42"))
      return Response.json({ number: 42, title: "일정", body: "x".repeat(20000) });
    const repo = url.includes("/schedule/") ? "schedule" : "coffee";
    return new Response(`${repo} ${url.split("/").at(-1)} 내용 ${"y".repeat(20000)}`);
  });
  const run = vi
    .fn()
    .mockResolvedValueOnce(
      completion('[{"repo":"coffee","terms":["match"]},{"repo":"schedule","issues":[42]}]', 1),
    )
    .mockResolvedValueOnce(completion("확인했습니다.", 2));
  await research({ run } as unknown as Ai, [question], vi.fn(), signal);
  const input = run.mock.calls[1][1].messages[1].content;
  for (const repo of ["coffee", "schedule"]) {
    expect(input.includes(`${repo} AGENTS.md 내용`)).toBe(true);
    expect(input.includes(`${repo} CONTRIBUTING.md 내용`)).toBe(true);
  }
  expect(input.includes("coffee match.ts 내용")).toBe(true);
  expect(input.includes("schedule #42")).toBe(true);
});

it("retains only the known planning cost if later GitHub reads fail", async () => {
  const read = github();
  const run = vi.fn(async () => {
    read.mockResolvedValue(new Response(null, { status: 403 }));
    return completion('[{"repo":"coffee","terms":["match"]}]', 12.2);
  });
  const settle = vi.fn();
  await expect(
    research({ run } as unknown as Ai, [question], vi.fn(), signal, settle),
  ).rejects.toThrow();
  expect(settle).toHaveBeenLastCalledWith(13);
});

it("sends an image and log to the model and reports real tool counts without retaining content in metrics", async () => {
  github();
  const { metrics } = await import("../src/server/metrics");
  const counters = metrics();
  const run = vi
    .fn()
    .mockResolvedValueOnce(completion('[{"repo":"coffee","terms":["matcher"]}]', 10))
    .mockResolvedValueOnce(completion("답변", 15));
  await research(
    { run } as unknown as Ai,
    [question],
    vi.fn(),
    signal,
    undefined,
    false,
    undefined,
    { images: ["data:image/png;base64,AAAA"], text: "오류 123" },
    counters,
  );
  const content = run.mock.calls[1][1].messages[1].content;
  expect(content[0].text).toContain("오류 123");
  expect(content[1]).toEqual({
    type: "image_url",
    image_url: { url: "data:image/png;base64,AAAA" },
  });
  expect(counters).toMatchObject({ kind: "저장소 조사", repo: "coffee", ai: 2, aiErrors: 0 });
  expect(counters.github).toBeGreaterThan(1);
  expect(JSON.stringify(counters)).not.toContain("오류 123");
});

it("finds an older issue and its discussion on a follow-up when anonymous catalog reads are exhausted", async () => {
  const repo = { ...catalog[0], default_branch: "main", name: "daleui" };
  const read = vi.fn(async (url: string) => {
    const request = new URL(url);
    if (request.searchParams.get("q")?.includes("ArcUI")) return Response.json({ items: [] });
    if (
      request.pathname === "/search/issues" &&
      request.searchParams.get("q")?.includes("repo:DaleStudy/daleui is:issue") &&
      request.searchParams.get("q")?.includes("Base")
    )
      return Response.json({
        items: [
          {
            number: 349,
            title: "Headless 컴포넌트 라이브러리",
            body: "Base UI와 대안을 조사해주세요.",
            comments: 1,
          },
        ],
      });
    if (request.pathname.endsWith("/issues/349/comments"))
      return Response.json([{ id: 123456, body: "Ark UI 전환 검토" }]);
    return new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } });
  });
  vi.stubGlobal("fetch", read);
  const run = vi
    .fn()
    .mockResolvedValueOnce(completion('[{"repo":"daleui","search":["BaseUI","ArcUI"]}]', 8))
    .mockResolvedValueOnce(completion("비교 [1]", 3));
  const messages = [
    "달레 UI의 테크 스택을 알려줘.",
    "왜 BaseUI가 아니라 ArcUI를 쓰는 거야?",
    "조사했던 이슈가 같은 게 있을 것 같은데?",
  ].map((text) => ({ ...question, text }));
  const result = await research(
    { run } as unknown as Ai,
    messages,
    vi.fn(),
    signal,
    undefined,
    true,
    undefined,
    undefined,
    undefined,
    { catalog: [repo] },
  );
  expect(result.sources[0]?.url).toBe("https://github.com/DaleStudy/daleui/issues/349");
  expect(result.sources[1]).toEqual({
    title: "daleui #349 댓글",
    url: "https://github.com/DaleStudy/daleui/issues/349#issuecomment-123456",
  });
  expect(run.mock.calls[1][1].messages[1].content).toContain(
    "[2] daleui #349 댓글\nArk UI 전환 검토",
  );
});
