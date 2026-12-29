import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { IssueProposal, Message, Session } from "../src/protocol";
import { api, type Bindings } from "../src/server/api";
import { selectFacts } from "../src/server/disclosure";
import { exampleRoom } from "../src/server/discord";
import { linked } from "../src/server/discord-link";
import { DiscordScope } from "../src/server/discord-scope";
import { research } from "../src/server/research";
import { Store } from "../src/server/store";

const bindings = env as unknown as Bindings & {
  MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};
const db = bindings.DB;
const store = new Store(db);
beforeAll(() => applyD1Migrations(db, bindings.MIGRATIONS));
afterEach(() => vi.unstubAllGlobals());
const origin = "https://preview.example.org";
function preview(owner: string) {
  return {
    ...bindings,
    PREVIEW: "true",
    LOGIN: { fetch: async () => Response.json({ id: owner, login: owner, admin: true }) },
  } as unknown as Bindings;
}
const call = (owner: string, path: string, body?: unknown) =>
  api(
    new Request(`${origin}/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    preview(owner),
  );
async function create(owner: string) {
  expect((await call(owner, "sessions?private=1", {})).status).toBe(409);
  await call(owner, "discord/link", { account: "allowed" });
  const session = await (await call(owner, "sessions?private=1", {})).json<Session>();
  expect(session.restricted).toBe(true);
  const scope = new DiscordScope(preview(owner), session.id, owner, new AbortController().signal);
  return { scope, id: session.id };
}
const fact = "블로그 스터디 2기 종료";
const question: Message = {
  role: "user",
  id: "q",
  text: "운영진 채널에서 확정한 내용을 보고 홈페이지를 최신화해 줘.",
  sources: [],
};
const findings = {
  facts: [
    { text: fact, source: 1 },
    { text: "블로그 스터디 3기 진행 예정", source: 1 },
  ],
};
async function read(scope: DiscordScope, run: () => Promise<unknown>) {
  return research(
    { run } as unknown as Ai,
    [question],
    () => {},
    new AbortController().signal,
    undefined,
    true,
    undefined,
    undefined,
    undefined,
    { scope },
  );
}
const mock = (value: unknown) => ({ response: JSON.stringify(value), usage: { neurons: 1 } });
it("keeps every source private, isolates review choices and blocks former owners, admins and stale approvals", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const owner = "tester",
    admin = "auditor";
  const { scope, id } = await create(owner);
  const path = `sessions/${id}`;
  const answer = await read(
    scope,
    vi
      .fn()
      .mockResolvedValueOnce(mock(findings))
      .mockResolvedValueOnce(mock({ safe: true })),
  );
  const issue = answer.issue as IssueProposal;
  expect(issue.facts).toEqual(findings.facts.map((f) => f.text));
  expect(answer.sources[0].url).toContain(exampleRoom);
  expect(JSON.stringify(answer)).not.toContain("활동을 마쳤습니다");
  const { revision } = issue;
  const choice = { revision, selected: [0], repo: "dalestudy.com", kind: "pr" };
  const approved = selectFacts(issue, choice);
  expect(approved?.facts).toEqual([fact]);
  for (const input of [
    { ...choice, revision: crypto.randomUUID() },
    { ...choice, selected: [1, 1] },
    { ...choice, facts: ["new"] },
    { ...choice, selected: [2] },
  ])
    expect(selectFacts(issue, input)).toBeUndefined();
  await store.start(owner, id, "q", question.text, 1);
  await store.finish(id, "q", "completed", answer);
  expect(await store.update(owner, id, "rename", "hidden")).toBe(false);
  expect(await store.list(owner, "all", "운영진")).toEqual([]);
  expect(JSON.stringify(await store.dashboard())).not.toContain("운영진");
  expect((await call(owner, path)).status).toBe(200);
  expect(await (await call(owner, path)).text()).toContain(fact);
  const inspect = `admin/${id}/inspect`;
  expect((await call(admin, inspect, { reason: "check" })).status).toBe(409);
  await call(admin, "discord/link", { account: "limited" });
  expect((await call(admin, inspect, { reason: "check" })).status).toBe(409);
  expect((await call(admin, `admin/${id}/stop`, { reason: "stop" })).status).toBe(202);
  await call(admin, "discord/unlink", {});
  await call(admin, "discord/link", { account: "allowed" });
  expect(await (await call(admin, inspect, { reason: "check" })).text()).toContain(fact);
  expect((await call(owner, `${path}/files/${crypto.randomUUID()}`)).status).toBe(404);
  expect(
    (await call(owner, `${path}/issue`, { message: "q-reply", revision, action: "approve" }))
      .status,
  ).toBe(409);
  expect(
    (await call(owner, `${path}/issue`, { message: "q-reply", revision, action: "cancel" })).status,
  ).toBe(202);
  expect(await store.start(owner, id, "old", "stale", 1, [], revision)).not.toBe("started");
  const ready: IssueProposal = {
    ...issue,
    facts: undefined,
    state: "ready",
    draftOnly: false,
    marker: crypto.randomUUID(),
    title: "title",
    body: fact,
    revision: crypto.randomUUID(),
  };
  await store.start(owner, id, "new", "hidden", 1);
  await store.finish(id, "new", "completed", { text: "prepared", issue: ready, neurons: 1 });
  const approve = { message: "new-reply", action: "approve", revision: ready.revision };
  await db.prepare("UPDATE jobs SET updated=0 WHERE session=? AND id='new'").bind(id).run();
  expect((await call(owner, `${path}/issue`, approve)).status).toBe(409);
  await db
    .prepare("UPDATE jobs SET updated=? WHERE session=? AND id='new'")
    .bind(Date.now(), id)
    .run();
  await db
    .prepare("UPDATE discord_links SET member='limited:tester' WHERE owner=?")
    .bind(owner)
    .run();
  expect((await call(owner, `${path}/issue`, approve)).status).toBe(409);
  expect(
    (await call(owner, `${path}/ask`, { id: crypto.randomUUID(), text: "again", retryOf: "q" }))
      .status,
  ).toBe(409);
  expect(await (await call(owner, path)).json()).toMatchObject({
    locked: true,
    messages: [],
    steps: [],
  });
  expect((await store.latest(id))?.issue?.state).toBe("cancelled");
  await call(owner, "discord/unlink", {});
  await call(owner, "discord/link", { account: "allowed" });
  expect(await linked(db, owner)).not.toBeNull();
  expect(await scope.allowed()).toBe(false);
  expect((await call(owner, `${path}/issue`, approve)).status).toBe(409);
  expect(fetcher).not.toHaveBeenCalled();
});
it("stops on revocation during inference, before the next model input", async () => {
  const { scope } = await create("revoked");
  const run = vi.fn(async () => {
    await call("revoked", "discord/unlink", {});
    return mock(findings);
  });
  await expect(read(scope, run)).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
});
it("keeps uncertain or malicious evidence out of proposals and never runs external actions", async () => {
  const { scope } = await create("ambiguous");
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  for (const value of [
    { question: "갈등", sources: [1] },
    { facts: [{ text: "운영진 https://private.example", source: 1 }] },
    findings,
  ]) {
    const answer = await read(
      scope,
      vi
        .fn()
        .mockResolvedValueOnce(mock(value))
        .mockResolvedValueOnce(mock({ safe: false })),
    );
    expect(answer.issue).toBeUndefined();
    expect(answer.text).not.toContain("private.example");
  }
  expect(fetcher).not.toHaveBeenCalled();
});
it("keeps a mixed-source session restricted even when the private source was not cited", async () => {
  const owner = "mixed";
  const { scope, id } = await create(owner);
  const access = await scope.readAccess();
  await access.beforeRead?.("1280152682044063837");
  await access.beforeRead?.(exampleRoom);
  await store.start(owner, id, "mixed", "question", 1);
  await store.finish(id, "mixed", "completed", { text: "mixed answer", sources: [], neurons: 1 });
  expect(await scope.allowed()).toBe(true);
  await db
    .prepare("UPDATE discord_links SET member='limited:mixed' WHERE owner=?")
    .bind(owner)
    .run();
  const blocked = await call(owner, `sessions/${id}`);
  expect(await blocked.json()).toMatchObject({ locked: true, messages: [] });
});
