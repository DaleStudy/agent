import { afterEach, expect, it, vi } from "vitest";
import type { Message } from "../src/protocol";
import { research } from "../src/server/research";

afterEach(() => vi.unstubAllGlobals());
function required<T>(item: T | undefined): T {
  if (!item) throw new Error("missing value");
  return item;
}
function fixture() {
  const sha = "a".repeat(40);
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("/orgs/"))
      return Response.json([
        { name: "skills", default_branch: "main", private: false, owner: { login: "DaleStudy" } },
      ]);
    if (url.includes("/comments") || url.includes("/reviews"))
      return Response.json([{ body: "address the link" }]);
    if (url.includes("/commits/")) return Response.json({ sha });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  const data = new Map<string, string>();
  const bucket = {
    put: async (k: string, v: string) => data.set(k, v),
    get: async (k: string) => (data.has(k) ? new Response(data.get(k)) : null),
  } as unknown as R2Bucket;
  const snapshot = { files: [{ path: "README.md", content: "B" }], lines: 2, diff: "-A\n+B" };
  const test = { passed: true, output: "ok" };
  const sandbox = {
    run: vi.fn(async (raw: string) => {
      const { action, sha: revision } = JSON.parse(raw);
      return JSON.stringify(
        (
          {
            clone: { sha: revision ?? sha, branch: revision ? null : "main" },
            list: { paths: "README.md", rules: "Keep it short" },
            read: { "README.md": "A" },
            edit: { updated: ["README.md"] },
            snapshot,
            test,
            restore: { restored: true },
          } as Record<string, unknown>
        )[action],
      );
    }),
    close: vi.fn(async () => {}),
  };
  const plan = { intent: "pr", repo: "skills" };
  const edit = {
    title: "docs: update",
    body: "Update readme",
    edits: [{ path: "README.md", old: "A", new: "B" }],
  };
  const answers: unknown[] = [plan, { paths: ["README.md"] }, edit];
  const run = vi.fn(async () => ({
    response: JSON.stringify(answers.shift()),
    usage: { neurons: 10 },
  }));
  const context = { session: "s", bucket, open: () => sandbox, record: vi.fn() };
  const ask = (text: string, history: Message[] = []) =>
    research(
      { run } as unknown as Ai,
      [...history, { role: "user", text, sources: [], id: "ask" }],
      vi.fn(),
      new AbortController().signal,
      undefined,
      true,
      context,
    );
  return { test, ask, data, sandbox, run, answers, snapshot, edit, plan, context, fetcher };
}

it("uses the published issue and repo instructions to prepare a tested PR, then releases the instance", async () => {
  const { ask, run, data, sandbox, answers } = fixture();
  answers.shift();
  const result = await ask("이 이슈를 해결하는 PR을 만들어 줘", [
    {
      role: "assistant",
      text: "등록 완료",
      sources: [],
      id: "prev",
      issue: {
        state: "published",
        repo: "skills",
        request: "",
        board: false,
        draftOnly: false,
        title: "typo",
        body: "Fix the link",
      },
    },
    {
      role: "assistant",
      text: "전송 완료",
      id: "posted",
      sources: [],
      issue: {
        state: "published",
        repo: "",
        request: "공지",
        board: false,
        draftOnly: false,
        discord: { channel: "1280152682044063837", name: "design" },
        body: "안내",
      },
    },
  ]);
  expect(result.issue).toMatchObject({
    state: "ready",
    repo: "skills",
    pull: { base: "main", diff: "-A\n+B", test: { passed: true } },
  });
  expect(JSON.stringify(run.mock.calls)).toContain("Keep it short");
  expect(JSON.stringify(run.mock.calls)).toContain("Fix the link");
  expect(data.size).toBe(1);
  expect(sandbox.close).toHaveBeenCalled();
});

it("requires independent review for large patches, rejects a forged final version and simulates without writes", async () => {
  const { snapshot, ask, context, fetcher } = fixture();
  snapshot.lines = 501;
  const { decidePull } = await import("../src/server/pull-publish");
  let current = required((await ask("PR 만들어 줘")).issue);
  const decide = (action: string, revision = current.revision, extra = {}) =>
    decidePull(
      current,
      0,
      { message: "reply", action, revision, ...extra },
      null,
      context,
      async (from, to) => {
        if (current !== from) return false;
        current = to;
        return true;
      },
    );
  const original = current.revision;
  expect(current.state).toBe("draft");
  expect(await decide("approve")).toBeUndefined();
  expect(await decide("review")).toBeTruthy();
  expect(current.state).toBe("ready");
  expect(await decide("approve", original)).toBeUndefined();
  expect(await decide("approve", current.revision, { branch: "main" })).toBeUndefined();
  const calls = fetcher.mock.calls.length;
  expect(await decide("approve")).toBeTruthy();
  expect(current).toMatchObject({ state: "published", simulated: true });
  expect(fetcher.mock.calls.length).toBe(calls);
  expect(await decide("approve")).toBeUndefined();
});

it("resumes a lost commit response, opens one PR, and never pushes a followup onto someone else's head", async () => {
  const { ask, context, answers, edit, fetcher } = fixture();
  const { decidePull } = await import("../src/server/pull-publish");
  let current = required((await ask("PR 만들어 줘")).issue);
  const { sha, branch } = required(current.pull);
  const head = "b".repeat(40);
  const user = { login: "dale", id: "123", token: "fixture" };
  let tip: { oid: string; message: string; parents: { nodes: { oid: string }[] } } | undefined;
  const nodes: unknown[] = [];
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "GET") return fetcher(_url);
    const {
      query,
      variables: { input },
    } = JSON.parse(init.body as string);
    if (query.includes("query "))
      return Response.json({
        data: {
          repository: {
            id: "repo",
            isPrivate: false,
            isArchived: false,
            nameWithOwner: "DaleStudy/skills",
            defaultBranchRef: { name: "main", target: { oid: sha } },
            ref: tip ? { target: tip } : null,
            pullRequests: { nodes },
          },
        },
      });
    if (query.includes("createRef")) {
      writes.push("branch");
      tip = { oid: sha, message: "base", parents: { nodes: [] } };
      return Response.json({ data: { createRef: { ref: { id: "ref" } } } });
    }
    if (query.includes("createCommitOnBranch")) {
      writes.push("commit");
      expect(input.expectedHeadOid).toBe(sha);
      expect(input.fileChanges.additions).toEqual([{ path: "README.md", contents: "Qg==" }]);
      tip = {
        oid: head,
        message: `${input.message.headline}\n\n${input.message.body}`,
        parents: { nodes: [{ oid: sha }] },
      };
      throw new Error("lost response");
    }
    writes.push("pr");
    nodes.push({
      number: 3,
      headRefName: branch,
      headRefOid: head,
      headRepository: { id: "repo" },
      baseRefName: "main",
      state: "OPEN",
      author: { login: "dale" },
    });
    throw new Error("connection lost");
  });
  const approve = () =>
    decidePull(
      current,
      0,
      { message: "reply", action: "approve", revision: current.revision },
      user,
      context,
      async (from, to) => {
        if (current !== from) return false;
        current = to;
        return true;
      },
    );
  await approve();
  expect(writes).toEqual(["branch", "commit", "pr"]);
  expect(current).toMatchObject({ state: "published", pull: { head, number: 3 } });
  answers.push({ paths: ["README.md"] }, edit);
  current = required(
    (
      await ask("이 PR의 리뷰를 반영해 줘", [
        { role: "assistant", text: "done", sources: [], id: "old", issue: current },
      ])
    ).issue,
  );
  expect(fetcher.mock.calls.filter(([url]) => url.includes("/3/"))).toHaveLength(3);
  expect(current.pull).toMatchObject({ followup: true, sha: head, branch, number: 3 });
  const changed = { ...required(tip), oid: "c".repeat(40) };
  tip = changed;
  await approve();
  expect(writes).toEqual(["branch", "commit", "pr"]);
  expect(current.state).toBe("retry");
});

it("rebuilds from the tested files on failure and shows the unresolved test", async () => {
  const { test, sandbox, ask, answers, edit, run } = fixture();
  test.passed = false;
  test.output = "test failed";
  answers.push({ paths: ["README.md"] }, edit);
  const result = await ask("PR 만들어 줘");
  expect(result.issue?.pull?.test).toEqual(test);
  expect(sandbox.close).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(run.mock.calls)).toContain("test failed");
  expect(sandbox.run.mock.calls.some(([value]) => JSON.parse(value).action === "restore")).toBe(
    true,
  );
});
it("blocks foreign PRs before starting a sandbox", async () => {
  const { ask, sandbox } = fixture();
  expect((await ask("DaleStudy/skills PR #55 리뷰 반영")).issue).toBeUndefined();
  expect(sandbox.run).not.toHaveBeenCalled();
});
it("does not restore another session's patch", async () => {
  const { ask, context, answers, plan } = fixture();
  const { issue } = await ask("PR 만들어 줘");
  context.session = "other";
  answers.push(plan);
  await expect(
    ask("수정 요청", [{ role: "assistant", text: "", id: "p", sources: [], issue }]),
  ).rejects.toThrow("저장한 변경");
});

it("can restore an approved preview for a review without rereading the org catalog", async () => {
  const { ask, answers, edit, fetcher, sandbox } = fixture();
  const issue = required((await ask("PR 만들어 줘")).issue);
  issue.state = "published";
  issue.simulated = true;
  answers.push({ paths: ["README.md"] }, edit);
  fetcher.mockClear();
  const reviewed = await ask("이 PR에 리뷰 반영해 줘", [
    { role: "assistant", text: "", id: "p", sources: [], issue },
  ]);
  expect(fetcher).not.toHaveBeenCalled();
  expect(reviewed.issue?.pull).toMatchObject({ branch: issue.pull?.branch, followup: true });
  expect(sandbox.run.mock.calls.some(([v]) => JSON.parse(v).baseline === true)).toBe(true);
});
it("prepares an explicit PR through public git when the anonymous API quota is exhausted", async () => {
  const { ask, answers, fetcher, sandbox } = fixture();
  answers.shift();
  fetcher.mockImplementation(
    async () => new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
  );
  const result = await ask("DaleStudy/skills 설명을 다듬는 PR 만들어 줘");
  expect(result.issue?.pull).toMatchObject({ base: "main", sha: "a".repeat(40) });
  expect(fetcher).not.toHaveBeenCalled();
  expect(JSON.parse(sandbox.run.mock.calls[0][0])).toEqual({ action: "clone", repo: "skills" });
});
