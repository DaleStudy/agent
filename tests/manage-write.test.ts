import { afterEach, expect, it, vi } from "vitest";
import type { Change } from "../src/protocol";
import { applyChanges } from "../src/server/manage-write";

const issue: Change = {
  repo: "skills",
  number: 17,
  node: "I17",
  title: "작업",
  body: "원문",
  updated: "2026-01-01T00:00:00Z",
  state: "open",
  reason: null,
  why: "완료",
  selected: true,
  patch: { kind: "close", reason: "COMPLETED", comment: "완료했습니다." },
};
const actor = { login: "member", id: "3", token: "test-token" };
afterEach(() => vi.unstubAllGlobals());
function query(current: Partial<Change> = {}, comments: unknown[] = []) {
  const c = { ...issue, ...current };
  return {
    repository: {
      isPrivate: false,
      isArchived: false,
      hasIssuesEnabled: true,
      nameWithOwner: "DaleStudy/skills",
      issue: {
        id: c.node,
        number: c.number,
        title: c.title,
        body: c.body,
        state: c.state.toUpperCase(),
        stateReason: c.reason,
        updatedAt: c.updated,
        comments: { nodes: comments },
      },
    },
  };
}
const comment = {
  id: "C1",
  url: "https://github.com/DaleStudy/skills/issues/17#issuecomment-1",
  body: "완료했습니다.",
  author: { login: "member" },
};
function mock(...responses: unknown[]) {
  const calls: { query: string; variables: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    expect(url).toBe("https://api.github.com/graphql");
    expect(new Headers(options.headers).get("Authorization")).toBe("Bearer test-token");
    calls.push(JSON.parse(String(options.body)));
    const data = responses.shift();
    if (data instanceof Error) throw data;
    if (data === "denied") return Response.json({ errors: [{ type: "FORBIDDEN" }] });
    return Response.json({ data });
  });
  return () => calls.filter((c) => c.query.trim().startsWith("mutation"));
}
const run = (items: Change[]) => applyChanges(items, actor, async () => {});
it("checkpoints a posted comment and retries only the failed close", async () => {
  const writes = mock(
    query(),
    { addComment: { commentEdge: { node: comment } } },
    query({}, [comment]),
    "denied",
    query({}, [comment]),
    { closeIssue: { issue: { id: "I17", state: "CLOSED", stateReason: "COMPLETED" } } },
  );
  const [failed] = await run([issue]);
  expect(failed).toMatchObject({ commented: comment.url, problem: expect.any(String) });
  expect((await run([failed]))[0].done).toBe(true);
  expect(writes().filter((c) => c.query.includes("addComment"))).toHaveLength(1);
  expect(writes().filter((c) => c.query.includes("closeIssue"))).toHaveLength(2);
});
it("never touches skipped or finished issues and refuses to overwrite a stale draft", async () => {
  const writes = mock(query({ title: "다른 사람이 수정함" }));
  const result = await run([{ ...issue, selected: false }, { ...issue, done: true }, issue]);
  expect(result[2].problem).toContain("변경");
  expect(writes()).toHaveLength(0);
});
it("reconciles a lost comment response without posting again", async () => {
  const writes = mock(query(), new Error("offline"), query({}, [comment]));
  const [result] = await run([{ ...issue, patch: { kind: "comment", comment: comment.body } }]);
  expect(result).toMatchObject({ done: true, commented: comment.url });
  expect(writes()).toHaveLength(1);
});
it("does not write after losing the approval lock", async () => {
  const writes = mock(query());
  await expect(
    applyChanges([issue], actor, async () => {
      throw new Error("conflict");
    }),
  ).rejects.toThrow();
  expect(writes()).toHaveLength(0);
});
it("sends just the edited field and recovers the confirmed result", async () => {
  const writes = mock(query(), new Error("timeout"), query({ title: "새 제목" }));
  const [result] = await run([
    { ...issue, patch: { kind: "edit", title: "새 제목", body: issue.body } },
  ]);
  expect(result.done).toBe(true);
  expect(writes().map((w) => w.variables.input)).toEqual([{ id: "I17", title: "새 제목" }]);
});
it("uses the canonical issue node for a duplicate and sends no omitted comment", async () => {
  const writes = mock(query({ number: 3, node: "I3" }), query(), {
    closeIssue: { issue: { id: issue.node, state: "CLOSED", stateReason: "DUPLICATE" } },
  });
  const [result] = await run([
    { ...issue, patch: { kind: "close", reason: "DUPLICATE", duplicate: 3, comment: "" } },
  ]);
  expect(result.done).toBe(true);
  expect(writes().map((w) => w.variables.input)).toEqual([
    { issueId: "I17", stateReason: "DUPLICATE", duplicateIssueId: "I3" },
  ]);
});
it("reopens a closed issue after checking its current state", async () => {
  const closed = {
    ...issue,
    state: "closed" as const,
    reason: "COMPLETED" as const,
    patch: { kind: "reopen" as const },
  };
  const writes = mock(query(closed), { reopenIssue: { issue: { id: issue.node, state: "OPEN" } } });
  expect((await run([closed]))[0].done).toBe(true);
  expect(writes()[0].query).toContain("reopenIssue");
});

it("keeps a pending comment when the verification read is forbidden", async () => {
  const writes = mock(query(), new Error("lost"), "denied", query({}, [comment]));
  const [pending] = await run([{ ...issue, patch: { kind: "comment", comment: comment.body } }]);
  expect(pending.pending?.step).toBe("comment");
  const [verified] = await run([pending]);
  expect(verified.done).toBe(true);
  expect(writes()).toHaveLength(1);
});

it("does not close over a new discussion following the approved comment", async () => {
  const writes = mock(
    query(),
    { addComment: { commentEdge: { node: comment } } },
    query({}, [
      comment,
      { ...comment, id: "C2", url: "https://github.com/DaleStudy/skills/issues/17#issuecomment-2" },
    ]),
  );
  const [changed] = await run([issue]);
  expect(changed.problem).toContain("변경");
  expect(writes()).toHaveLength(1);
});

it("retries failed items without touching successes in the same batch", async () => {
  const second: Change = {
    ...issue,
    number: 18,
    node: "I18",
    patch: { kind: "close", reason: "COMPLETED", comment: "" },
  };
  const writes = mock(
    query(),
    { closeIssue: { issue: { id: "I17", state: "CLOSED", stateReason: "COMPLETED" } } },
    query(second),
    "denied",
    query(second),
    { closeIssue: { issue: { id: "I18", state: "CLOSED", stateReason: "COMPLETED" } } },
  );
  const partial = await run([
    { ...issue, patch: { kind: "close", reason: "COMPLETED", comment: "" } },
    second,
  ]);
  expect(partial[0].done).toBe(true);
  expect(partial[1].problem).toBeTruthy();
  expect((await run(partial)).every((c) => c.done)).toBe(true);
  expect(writes().map((w) => (w.variables.input as { issueId: string }).issueId)).toEqual([
    "I17",
    "I18",
    "I18",
  ]);
});
