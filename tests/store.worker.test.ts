import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, expect, it } from "vitest";
import { Store } from "../src/server/store";

const { DB, MIGRATIONS } = env as unknown as {
  DB: D1Database;
  MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};
beforeAll(() => applyD1Migrations(DB, MIGRATIONS));
beforeEach(async () => {
  await DB.exec("DELETE FROM jobs; DELETE FROM sessions;");
});
const store = new Store(DB);
it("restricts ownership and serializes concurrent starts across sessions", async () => {
  const owner = "first";
  const sessions = await Promise.all([1, 2, 3].map(() => store.create(owner)));
  expect(await store.owned("other", sessions[0].id)).toBeUndefined();
  const accepted = await Promise.all(
    sessions.map((s) => store.start(owner, s.id, "same-id", "question", 50)),
  );
  expect(accepted.filter((v) => v === "started")).toHaveLength(2);
  expect(await store.usage(owner)).toEqual({ running: 2, neurons: 100 });
});
it("restores messages exactly once on replay and settles the daily reservation", async () => {
  const { id } = await store.create("second");
  expect(await store.start("second", id, "job", "매칭 방법", 200)).toBe("started");
  expect(await store.start("second", id, "job", "매칭 방법", 200)).toBe("duplicate");
  expect(await store.start("second", id, "another", "hello", 200)).toBe("busy");
  await store.finish(id, "job", "completed", { text: "설명", sources: [], neurons: 10 });
  await store.finish(id, "job", "failed");
  expect(await store.start("second", id, "job", "매칭 방법", 200)).toBe("duplicate");
  expect((await store.messages(id)).map((m) => m.text)).toEqual(["매칭 방법", "설명"]);
  expect((await store.owned("second", id))?.status).toBe("completed");
  expect(await store.usage("second")).toEqual({ running: 0, neurons: 10 });
  const other = await store.create("third");
  expect(await store.start("third", other.id, "job", "hello", 9991)).toBe("limit");
});

it("only claims the latest revision once, blocking edits while registration is in flight", async () => {
  const { id } = await store.create("owner");
  const proposal = {
    state: "ready",
    title: "안내 개선",
    body: "배경",
    repo: "coffee",
    request: "신청",
    board: true,
    draftOnly: false,
  } as const;
  for (const job of ["first", "second"]) {
    await store.start("owner", id, job, "작업", 10);
    await store.finish(id, job, "completed", { issue: proposal, text: "검토", neurons: 5 });
  }
  expect((await store.list("owner"))[0].status).toBe("waiting");
  const claim = (job: string) =>
    store.transition(id, job, proposal, { ...proposal, state: "publishing" });
  expect(await claim("first")).toBe(false);
  expect(await Promise.all([claim("second"), claim("second")])).toEqual(
    expect.arrayContaining([true, false]),
  );
  expect(await store.start("owner", id, "third", "수정", 10)).toBe("busy");
  expect((await store.messages(id)).at(-1)?.issue?.state).toBe("publishing");
});

it("searches Korean text once within each owner's folders and restores only before day 30", async () => {
  const { id } = await store.create("me");
  await store.start("me", id, "q", "테스트", 20);
  await store.finish(id, "q", "completed", { text: "부분 문자열, 문자열", neurons: 5 });
  expect((await store.list("me", "all", "문자열")).map((s) => s.id)).toEqual([id]);
  expect(await store.update("other", id, "archive")).toBe(false);
  expect(await store.update("me", id, "rename", "새 제목")).toBe(true);
  expect(await store.update("me", id, "archive")).toBe(true);
  expect(await store.list("me")).toHaveLength(0);
  expect(await store.list("me", "archive", "제목")).toHaveLength(1);
  expect(await store.update("me", id, "trash")).toBe(true);
  expect(await store.owned("me", id)).toBeUndefined();
  expect(await store.list("me", "all", "테스트")).toHaveLength(0);
  expect(await store.update("me", id, "restore")).toBe(true);
  expect((await store.owned("me", id))?.title).toBe("새 제목");
  expect(await store.update("me", id, "trash")).toBe(true);
  await DB.prepare("update sessions set deleted=? where id=?")
    .bind(Date.now() - 30 * 86400000, id)
    .run();
  expect(await store.update("me", id, "restore")).toBe(false);
  expect(await store.expired()).toEqual([{ id }]);
});

it("aggregates expired usage once without retaining messages, owners or audit reasons", async () => {
  const { id } = await store.create("42", "private-owner");
  await store.start("42", id, "x", "private-prompt", 123);
  await store.finish(id, "x", "completed", {
    text: "private-answer",
    neurons: 7,
    metrics: {
      repo: "coffee",
      kind: "저장소 조사",
      ai: 2,
      aiErrors: 0,
      github: 3,
      githubErrors: 1,
      sandbox: 0,
      commands: 0,
      commandErrors: 0,
      elapsed: 12,
    },
  });
  await store.inspect("other", id, "inspect", "private-reason");
  expect((await store.dashboard()).audit[0].target).toBe(id);
  await store.update("42", id, "trash");
  await DB.prepare("update sessions set deleted=1 where id=?").bind(id).run();
  await store.purge(id);
  await store.purge(id);
  expect(await store.messages(id)).toEqual([]);
  const result = await store.dashboard();
  expect(JSON.stringify(result)).not.toContain("private-");
  expect(result.totals).toContainEqual(
    expect.objectContaining({
      repo: "coffee",
      count: 1,
      neurons: 7,
      githubErrors: 1,
      status: "completed",
    }),
  );
});
