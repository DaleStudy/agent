import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vitest";
import type { Detail, DiscordTarget, Session } from "../src/protocol";
import { api, type Bindings } from "../src/server/api";
import { authenticate } from "../src/server/auth";
import { research } from "../src/server/research";

vi.mock("../src/server/auth", () => ({ authenticate: vi.fn() }));
vi.mock("../src/server/research", () => ({ research: vi.fn() }));
const bindings = env as unknown as Bindings & {
  MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};
beforeAll(() => applyD1Migrations(bindings.DB, bindings.MIGRATIONS));
const user = { id: "42", login: "dale" };
function call(path: string, method = "GET", body?: unknown, origin = "https://example.org") {
  return api(
    new Request(`https://example.org/api/sessions${path}`, {
      method,
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    bindings,
  );
}
it("checks authentication, owner and origin before dispatch", async () => {
  vi.mocked(authenticate).mockResolvedValue(null);
  expect((await call("")).status).toBe(401);
  vi.mocked(authenticate).mockResolvedValue(user);
  expect((await call("", "POST", undefined, "https://wrong.org")).status).toBe(403);
  const { id } = await (await call("", "POST")).json<Session>();
  vi.mocked(authenticate).mockResolvedValue({ id: "2", login: "other" });
  for (const [path, method] of [
    ["", "GET"],
    ["/events", "GET"],
    ["/ask", "POST"],
    ["/stop", "POST"],
  ]) {
    expect((await call(`/${id}${path}`, method)).status).toBe(404);
  }
});
it("continues without a socket, restores the response once and preserves steps", async () => {
  vi.mocked(authenticate).mockResolvedValue(user);
  vi.mocked(research).mockImplementation(async (_ai, _messages, step) => {
    step("coffee/matcher.ts 읽기");
    return {
      text: "답변",
      sources: [{ title: "coffee", url: "https://github.com/DaleStudy/coffee" }],
      neurons: 40,
    };
  });
  const { id } = await (await call("", "POST")).json<Session>();
  const question = { id: crypto.randomUUID(), text: "커피챗은 어떻게 매칭해?" };
  const path = `/${id}`;
  expect((await call(`${path}/ask`, "POST", question)).status).toBe(202);
  const read = async () => (await call(path)).json<Detail>();
  await vi.waitFor(async () => expect((await read()).session.status).toBe("completed"));
  expect((await call(`${path}/ask`, "POST", question)).status).toBe(202);
  const restored = await read();
  expect(restored.messages.map((m) => m.text)).toEqual([question.text, "답변"]);
  expect(restored.steps).toContain("coffee/matcher.ts 읽기");
  expect(research).toHaveBeenCalledTimes(1);
});

it("emits invalidations without message text, cancels and keeps the question", async () => {
  vi.mocked(authenticate).mockResolvedValue(user);
  vi.mocked(research).mockImplementationOnce(async (_ai, _messages, step, signal) => {
    step("파일 읽기");
    await new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
    throw new Error("unexpected continuation");
  });
  const { id } = await (await call("", "POST")).json<Session>();
  const url = `https://example.org/api/sessions/${id}/events`;
  const ws = await api(
    new Request(url, { headers: { origin: "https://example.org", upgrade: "websocket" } }),
    bindings,
  );
  expect(ws.status).toBe(101);
  const socket = ws.webSocket;
  if (!socket) throw new Error("no websocket");
  socket.accept();
  const events: unknown[] = [];
  socket.addEventListener("message", (event) => {
    events.push(event.data);
  });
  const text = "비공개 질문";
  await call(`/${id}/ask`, "POST", { id: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(events).toContain("changed"));
  expect(events.every((value) => value === "changed")).toBe(true);
  socket.close();
  await call(`/${id}/stop`, "POST");
  await vi.waitFor(async () => {
    const detail = await (await call(`/${id}`)).json<Detail>();
    expect(detail.session.status).toBe("stopped");
    expect(detail.messages.map((m) => m.text)).toEqual([text]);
  });
});

it("releases the entire reservation on failure before inference", async () => {
  vi.mocked(authenticate).mockResolvedValue(user);
  const usage = async () => (await (await call("")).json<{ neurons: number }>()).neurons;
  const before = await usage();
  vi.mocked(research).mockRejectedValueOnce(new Error("GitHub unavailable"));
  const { id } = await (await call("", "POST")).json<Session>();
  await call(`/${id}/ask`, "POST", { id: crypto.randomUUID(), text: "매칭" });
  await vi.waitFor(async () =>
    expect((await (await call(`/${id}`)).json<Detail>()).session.status).toBe("failed"),
  );
  expect(await usage()).toBe(before);
});

it("finishes after the last tab closes and restores the linked answer on reconnect", async () => {
  vi.mocked(authenticate).mockResolvedValue(user);
  const { id } = await (await call("", "POST")).json<Session>();
  const connect = async () => {
    const response = await api(
      new Request(`https://example.org/api/sessions/${id}/events`, {
        headers: { origin: "https://example.org", upgrade: "websocket" },
      }),
      bindings,
    );
    if (!response.webSocket) throw new Error("Failed to connect");
    response.webSocket.accept();
    return response.webSocket;
  };
  const first = await connect();
  const { promise, resolve } = Promise.withResolvers<void>();
  const source = {
    title: "coffee/match/matcher.ts",
    url: "https://github.com/DaleStudy/coffee/blob/main/match/matcher.ts",
  };
  vi.mocked(research).mockImplementationOnce(async () => {
    await promise;
    return { text: "매칭 결과 [1]", sources: [source], neurons: 14 };
  });
  const read = async () => (await call(`/${id}`)).json<Detail>();
  await call(`/${id}/ask`, "POST", { id: crypto.randomUUID(), text: "커피챗은 어떻게 매칭해?" });
  expect((await read()).session.status).toBe("running");
  first.close();
  resolve();
  await vi.waitFor(async () => expect((await read()).session.status).toBe("completed"));
  const second = await connect();
  const restored = await read();
  expect(restored.messages).toHaveLength(2);
  expect(restored.messages[1]).toMatchObject({ text: "매칭 결과 [1]", sources: [source] });
  second.close();
});

it("checks preview identity through the login Worker on each request", async () => {
  const origin = "https://dalestudy-agent-pr-30.dalestudy.workers.dev";
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(user))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const preview: Bindings = {
    ...bindings,
    PREVIEW: "true",
    LOGIN: { fetch } as unknown as Fetcher,
  };
  const request = new Request(`${origin}/api/sessions`, { headers: { Cookie: "session=test" } });
  const response = await api(request, preview);
  const overview = await response.json();
  expect(overview).toMatchObject({ login: user.login, preview: true, discord: true });
  expect(overview).not.toHaveProperty("community");
  expect(fetch).toHaveBeenCalledWith(new URL("/identity?role=1", origin), {
    headers: { Cookie: "session=test" },
    redirect: "manual",
  });
  expect((await api(request, preview)).status).toBe(401);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("approves just the current preview message once and ignores client changes", async () => {
  const origin = "https://dalestudy-agent-pr-31.dalestudy.workers.dev";
  const identity = vi.fn(async () => Response.json(user));
  const preview: Bindings = {
    ...bindings,
    PREVIEW: "true",
    LOGIN: { fetch: identity } as unknown as Fetcher,
  };
  const send = (path: string, body?: unknown) =>
    api(
      new Request(`${origin}/api/sessions${path}`, {
        method: body ? "POST" : "GET",
        headers: { origin },
        body: JSON.stringify(body),
      }),
      preview,
    );
  const { id } = await (await send("", {})).json<Session>();
  const read = async () => (await send(`/${id}`)).json<Detail>();
  const approve = (message: string) =>
    send(`/${id}/issue`, { message, action: "approve", repo: "other", body: "changed" });
  const submit = async (title: string) => {
    vi.mocked(research).mockResolvedValueOnce({
      text: "검토",
      neurons: 10,
      sources: [],
      issue: {
        state: "ready",
        title,
        body: "원문",
        marker: crypto.randomUUID(),
        repo: "coffee",
        board: true,
        draftOnly: false,
        request: title,
      },
    });
    const job = crypto.randomUUID();
    await send(`/${id}/ask`, { id: job, text: title });
    await vi.waitFor(async () => expect((await read()).session.status).toBe("waiting"));
    return `${job}-reply`;
  };
  const old = await submit("안내");
  const latest = await submit("모바일");
  expect((await approve(old)).status).toBe(409);
  expect((await approve(latest)).status).toBe(202);
  expect((await approve(latest)).status).toBe(409);
  expect((await read()).messages.at(-1)?.issue).toMatchObject({
    state: "published",
    repo: "coffee",
    title: "모바일",
    body: "원문",
    simulated: true,
  });
  const cancelled = await submit("취소");
  expect((await send(`/${id}/issue`, { message: cancelled, action: "cancel" })).status).toBe(202);
  expect((await approve(cancelled)).status).toBe(409);
});

it("freezes selected issue changes at review and accepts only that revision once", async () => {
  const origin = "https://dalestudy-agent-pr-32.dalestudy.workers.dev";
  const preview: Bindings = {
    ...bindings,
    PREVIEW: "true",
    LOGIN: { fetch: async () => Response.json(user) } as unknown as Fetcher,
  };
  const send = (path: string, body?: unknown) =>
    api(
      new Request(`${origin}/api/sessions${path}`, {
        method: body ? "POST" : "GET",
        headers: { origin },
        body: JSON.stringify(body),
      }),
      preview,
    );
  const { id } = await (await send("", {})).json<Session>();
  const get = async () => (await (await send(`/${id}`)).json<Detail>()).messages.at(-1)?.issue;
  const job = crypto.randomUUID();
  const changes = [1, 2, 3].map((number) => ({
    number,
    repo: "skills",
    node: `I${number}`,
    state: "open" as const,
    reason: null,
    title: "작업",
    body: "본문",
    updated: "2025-01-01",
    why: "오래됨",
    selected: false,
    patch: { kind: "close" as const, reason: "NOT_PLANNED" as const, comment: "이유" },
  }));
  vi.mocked(research).mockResolvedValueOnce({
    text: "정리",
    neurons: 1,
    sources: [],
    issue: {
      state: "draft",
      revision: "r1",
      changes,
      repo: "skills",
      request: "정리",
      draftOnly: false,
      board: false,
    },
  });
  await send(`/${id}/ask`, { id: job, text: "정리" });
  await vi.waitFor(async () => expect((await get())?.changes).toHaveLength(3));
  const decide = (action: string, revision: string, choices?: unknown) =>
    send(`/${id}/issue`, { action, message: `${job}-reply`, revision, choices });
  expect((await decide("approve", "r1")).status).toBe(409);
  const selection = [
    { index: 0, patch: { ...changes[0].patch, comment: "최종 댓글", reason: "COMPLETED" } },
    { index: 2, patch: { ...changes[2].patch, comment: "" } },
  ];
  for (const forged of [
    [],
    [selection[0], selection[0]],
    [{ ...selection[1], index: 9 }],
    [{ index: 0, patch: { kind: "reopen" } }],
    [{ ...selection[0], repo: "other" }],
  ]) {
    expect((await decide("review", "r1", forged)).status).toBe(409);
  }
  expect((await decide("review", "r1", selection)).status).toBe(202);
  const ready = await get();
  expect(ready?.state).toBe("ready");
  expect((await decide("approve", "r1")).status).toBe(409);
  const revision = ready?.revision ?? "";
  expect((await decide("approve", revision, selection)).status).toBe(409);
  expect((await decide("approve", revision)).status).toBe(202);
  expect((await decide("approve", revision)).status).toBe(409);
  const final = await get();
  expect(final?.simulated).toBe(true);
  expect(final?.changes?.map((c) => [c.number, c.done, c.patch])).toEqual([
    [1, true, selection[0].patch],
    [2, undefined, changes[1].patch],
    [3, true, selection[1].patch],
  ]);
});

it("allows owners to inspect with an audit reason but never to act as another maintainer", async () => {
  vi.mocked(authenticate).mockResolvedValue(user);
  const { id } = await (await call("", "POST")).json<Session>();
  const admin = (path: string, reason?: string) =>
    api(
      new Request(`https://example.org/api/admin${path}`, {
        method: reason === undefined ? "GET" : "POST",
        headers: { origin: "https://example.org" },
        body: reason === undefined ? undefined : JSON.stringify({ reason }),
      }),
      bindings,
    );
  expect((await admin("")).status).toBe(403);
  vi.mocked(authenticate).mockResolvedValue({ id: "99", login: "boss", admin: true });
  expect((await call(`/${id}`)).status).toBe(404);
  expect((await call(`/${id}/manage`, "POST", { action: "trash" })).status).toBe(409);
  expect((await admin(`/${id}/inspect`, " ")).status).toBe(400);
  expect((await admin(`/${id}/inspect`, "장애 확인")).status).toBe(200);
  expect((await admin("")).status).toBe(200);
  expect(await (await admin("")).json()).toMatchObject({
    audit: [expect.objectContaining({ actor: "boss", target: id, reason: "장애 확인" })],
  });
  expect((await call(`/${id}/ask`, "POST", { id: crypto.randomUUID(), text: "x" })).status).toBe(
    404,
  );
});

it("retains owner-only attachments across trash and restore and purges R2 and session state at expiry", async () => {
  vi.mocked(authenticate).mockResolvedValue(user);
  vi.mocked(research).mockResolvedValueOnce({ text: "answer", sources: [], neurons: 22 });
  const { id } = await (await call("", "POST")).json<Session>();
  const upload = async (file: File) => {
    const form = new FormData();
    form.append("text", "분석");
    form.append("id", crypto.randomUUID());
    form.append("files", file);
    return api(
      new Request(`https://example.org/api/sessions/${id}/ask`, {
        method: "POST",
        headers: { origin: "https://example.org" },
        body: form,
      }),
      bindings,
    );
  };
  expect((await upload(new File(["bad"], "x.png", { type: "image/png" }))).status).toBe(400);
  expect((await upload(new File(["오류 기록"], "log.txt", { type: "text/plain" }))).status).toBe(
    202,
  );
  const read = async () => (await call(`/${id}`)).json<Detail>();
  await vi.waitFor(async () => expect((await read()).session.status).toBe("completed"));
  const file = (await read()).messages[0].files?.[0];
  expect(file?.name).toBe("log.txt");
  const path = `/${id}/files/${file?.id}`;
  expect(await (await call(path)).text()).toBe("오류 기록");
  vi.mocked(authenticate).mockResolvedValue({ id: "99", login: "boss", admin: true });
  expect((await call(path)).status).toBe(404);
  vi.mocked(authenticate).mockResolvedValue(user);
  const manage = (action: string) => call(`/${id}/manage`, "POST", { action });
  await manage("trash");
  expect((await call(path)).status).toBe(404);
  await manage("restore");
  expect(await (await call(path)).text()).toBe("오류 기록");
  await manage("trash");
  await bindings.DB.prepare("update sessions set deleted=1 where id=?").bind(id).run();
  const { purgeExpired } = await import("../src/server/purge");
  await purgeExpired(bindings);
  expect((await bindings.PATCHES.list({ prefix: `${id}/` })).objects).toHaveLength(0);
  expect((await manage("restore")).status).toBe(409);
});

it("does not expose a proxy for scheduled bot jobs", async () => {
  vi.mocked(authenticate).mockResolvedValue(user);
  const origin = "https://example.org";
  const request = new Request(`${origin}/api/community`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ action: "history" }),
  });
  expect((await api(request, bindings)).status).toBe(404);
});

it.each([
  undefined,
  { kind: "reaction", emoji: "👍", original: { id: "100000000000000101", content: "메시지" } },
  { kind: "thread", title: "주제", type: 0 },
] satisfies DiscordTarget["action"][])(
  "enforces a single owner-bound approval for Discord %o",
  async (action) => {
    const { withDiscord } = await import("../src/server/discord");
    await withDiscord({ preview: true }, new AbortController().signal, async (tools) => {
      expect(await tools.call("list_channels", {})).toContain("디자인시스템");
    });
    const origin = "https://dalestudy-agent-pr-48.dalestudy.workers.dev";
    let actor = "42";
    const preview = {
      ...bindings,
      PREVIEW: "true",
      LOGIN: { fetch: async () => Response.json({ id: actor, login: "tester" }) },
    } as unknown as Bindings;
    const send = (path: string, data?: unknown) =>
      api(
        new Request(`${origin}/api/sessions${path}`, {
          method: data ? "POST" : "GET",
          headers: { origin },
          body: JSON.stringify(data),
        }),
        preview,
      );
    const { id } = await (await send("", {})).json<Session>();
    const revision = crypto.randomUUID();
    const submit = async () => {
      const job = crypto.randomUUID();
      vi.mocked(research).mockResolvedValueOnce({
        text: "검토",
        neurons: 5,
        sources: [],
        issue: {
          state: "ready",
          discord: { channel: "1280152682044063837", name: "design", action },
          revision,
          repo: "",
          body: "최종 문안",
          board: false,
          draftOnly: false,
          request: "공지",
        },
      });
      expect((await send(`/${id}/ask`, { id: job, text: "Discord 공지 작성" })).status).toBe(202);
      await vi.waitFor(async () =>
        expect((await (await send(`/${id}`)).json<Detail>()).session.status).toBe("waiting"),
      );
      return { action: "approve", revision, message: `${job}-reply` };
    };
    const decide = (data: unknown) => send(`/${id}/issue`, data);
    const obsolete = await submit();
    const current = await submit();
    expect((await decide(obsolete)).status).toBe(409);
    expect((await decide({ ...current, body: "변조" })).status).toBe(409);
    expect((await decide({ ...current, revision: crypto.randomUUID() })).status).toBe(409);
    actor = "99";
    expect((await decide(current)).status).toBe(404);
    actor = "42";
    expect(
      (await Promise.all([decide(current), decide(current)])).map((r) => r.status).sort(),
    ).toEqual([202, 409]);
    const saved = await (await send(`/${id}`)).json<Detail>();
    expect(saved.messages.at(-1)?.issue).toMatchObject({
      simulated: true,
      state: "published",
      body: "최종 문안",
    });
    const cancelled = await submit();
    expect((await decide({ ...cancelled, action: "cancel" })).status).toBe(202);
    expect((await decide(cancelled)).status).toBe(409);
    const expired = await submit();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 901000);
    try {
      expect((await decide(expired)).status).toBe(409);
    } finally {
      clock.mockRestore();
    }
  },
);

it("persists a selected preview batch and accepts only the latest owner's final approval once", async () => {
  const preview = {
    ...bindings,
    PREVIEW: "true",
    LOGIN: { fetch: async () => Response.json({ id: "42", login: "dale" }) },
  } as unknown as Bindings;
  const origin = "https://dalestudy-agent-pr-64.dalestudy.workers.dev";
  const send = (path: string, body?: unknown) =>
    api(
      new Request(`${origin}/api/sessions${path}`, {
        method: body ? "POST" : "GET",
        headers: { origin },
        body: body ? JSON.stringify(body) : undefined,
      }),
      preview,
    );
  const { id } = await (await send("", {})).json<Session>();
  const channel = "100000000000000019";
  const { fixture } = await import("../src/server/access-remote");
  const revision = crypto.randomUUID(),
    job = crypto.randomUUID();
  vi.mocked(research).mockResolvedValueOnce({
    text: "검토",
    neurons: 0,
    sources: [],
    issue: {
      request: "초대",
      revision,
      state: "draft",
      board: false,
      draftOnly: false,
      repo: "",
      simulated: true,
      batch: [
        {
          channel,
          message: channel,
          account: fixture(channel),
          steps: [
            { kind: "invite", state: "available" },
            { kind: "role", state: "available" },
          ],
        },
      ],
    },
  });
  expect((await send(`/${id}/ask`, { id: job, text: "초대" })).status).toBe(202);
  const read = async () => (await (await send(`/${id}`)).json<Detail>()).messages.at(-1)?.issue;
  await vi.waitFor(async () => expect((await read())?.state).toBe("draft"));
  const decision = {
    revision,
    message: `${job}-reply`,
    action: "review",
    choices: [{ message: channel, operations: ["invite"], confirmed: true }],
  };
  const path = `/${id}/issue`;
  expect((await send(path, decision)).status).toBe(202);
  const approve = {
    revision: (await read())?.revision,
    message: decision.message,
    action: "approve",
  };
  expect((await send(path, { ...approve, revision })).status).toBe(409);
  expect(
    (await Promise.all([send(path, approve), send(path, approve)])).map((r) => r.status).sort(),
  ).toEqual([202, 409]);
  expect((await read())?.batch?.[0].steps).toMatchObject([
    { state: "done", by: "dale" },
    { state: "excluded" },
  ]);
});
