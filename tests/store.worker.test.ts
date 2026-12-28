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
