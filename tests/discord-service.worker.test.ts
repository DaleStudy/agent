import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { discordGuild, type Session } from "../src/protocol";
import { api, type Bindings } from "../src/server/api";
import { Discord, withDiscord } from "../src/server/discord";
import { callback, linked, previewOrigin } from "../src/server/discord-link";
import { previewCallback, previewRead } from "../src/server/discord-preview";
import { DiscordScope } from "../src/server/discord-scope";
import { type BotEnv, previewDiscord, productionDiscord } from "../src/server/discord-service";

const { DB, MIGRATIONS } = env as unknown as {
  DB: D1Database;
  MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};
beforeAll(() => applyD1Migrations(DB, MIGRATIONS));
afterEach(() => vi.unstubAllGlobals());
const member = "100000000000000080",
  bot = "100000000000000081";
const general = "100000000000000082",
  staff = "100000000000000083";
const origin = previewOrigin("42");
const cookie = "__Host-session=example";
const login = { origin, cookie };
const signal = new AbortController().signal;
const owner = "21";
function fixture() {
  let authorized = true,
    canRead = true;
  const LOGIN = {
    fetch: async (url: URL, init: RequestInit) => {
      if (
        !authorized ||
        url.origin !== origin ||
        new Headers(init.headers).get("cookie") !== cookie
      )
        return new Response(null, { status: 401 });
      return Response.json({ id: owner, login: "ops" });
    },
  } as unknown as Fetcher;
  const service: BotEnv = { DB, LOGIN, DISCORD_TOKEN: "fixture", DISCORD_CLIENT_ID: bot };
  const DISCORD_READ = {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      previewDiscord(new Request(input, init), service),
  } as unknown as Fetcher;
  const bindings = { DB, LOGIN, PREVIEW: "true", DISCORD_READ } as Bindings;
  const calls: Request[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    calls.push(request);
    const path = new URL(url).pathname;
    if (path.endsWith("/token"))
      return Response.json({ token_type: "Bearer", access_token: "discard", scope: "identify" });
    if (path.endsWith("/users/@me"))
      return Response.json({
        id: request.headers.get("authorization") === "Bearer discard" ? member : bot,
      });
    const roles = [{ id: discordGuild, permissions: "66560" }];
    if (path.endsWith("/roles")) return Response.json(roles);
    if (path.endsWith("/channels") || path.endsWith(`/channels/${staff}`)) {
      const rooms = [
        { id: general, guild_id: discordGuild, name: "public", type: 0, permission_overwrites: [] },
        {
          id: staff,
          guild_id: discordGuild,
          name: "restricted",
          type: 0,
          permission_overwrites: [
            { type: 0, id: discordGuild, deny: "1024", allow: "0" },
            ...[bot, ...(canRead ? [member] : [])].map((id) => ({
              type: 1,
              id,
              allow: "1024",
              deny: "0",
            })),
          ],
        },
      ];
      return Response.json(path.endsWith("/channels") ? rooms : rooms[1]);
    }
    if (path.endsWith(discordGuild))
      return Response.json({ id: discordGuild, owner_id: bot, roles });
    if (path.includes("/members/"))
      return Response.json({ user: { id: path.split("/").at(-1) }, roles: [] });
    if (path.endsWith("/messages/100000000000000084"))
      return Response.json({
        id: "100000000000000084",
        channel_id: staff,
        author: { username: "example" },
        content: "one example",
      });
    if (path.endsWith("/messages"))
      return Response.json([
        {
          id: "100000000000000084",
          channel_id: staff,
          author: { username: "example" },
          content: "example",
        },
      ]);
    return new Response(null, { status: 404 });
  });
  const call = (path: string, method = "POST") =>
    api(new Request(new URL(path, origin), { method, headers: { cookie, origin } }), bindings);
  return {
    call,
    service,
    bindings,
    DISCORD_READ,
    calls,
    revoke: () => {
      canRead = false;
    },
    logout: () => {
      authorized = false;
    },
  };
}
it("revalidates the preview identity and only accepts typed reads and drafts, never bot requests", async () => {
  const f = fixture();
  const { access } = previewRead(f.DISCORD_READ, login, signal);
  await withDiscord(access, signal, async (tools) => {
    const list = await tools.call("list_channels", {});
    expect(list).toContain("public");
    expect(list).not.toContain("restricted");
    await expect(tools.call("read_messages", { channel: staff })).rejects.toThrow();
    expect(await tools.call("draft_message", { channel: general, body: "draft" })).toContain(
      "draft",
    );
    expect(
      f.calls.every((r) => r.method === "GET" && r.headers.get("authorization") === "Bot fixture"),
    ).toBe(true);
  });
  f.calls.length = 0;
  for (const [url, body] of [
    [`${origin}/read`, { tool: { name: "post_message", args: {} } }],
    [`${origin}/read`, { reader: member, tool: { name: "list_channels", args: {} } }],
    [`https://discord.com/api/v10/channels/${general}/messages`, { content: "no" }],
    [`${previewOrigin("43")}/read`, { tool: { name: "list_channels", args: {} } }],
  ] as const) {
    expect(
      (
        await f.DISCORD_READ.fetch(url, {
          method: "POST",
          headers: { cookie },
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(403);
  }
  f.logout();
  await expect(access.remote?.("list_channels", {})).rejects.toThrow();
  expect(f.calls).toHaveLength(0);
});
it("binds real preview links to one PR, enforces the rollout gate and rechecks saved sources", async () => {
  const f = fixture();
  const key = `pr-42:${owner}`;
  const start = await (await f.call("/api/discord/link")).json<{ url: string }>();
  const params = new URL(start.url).searchParams;
  expect(params.get("redirect_uri")).toBe(callback);
  const state = params.get("state");
  const req = new Request(`${callback}?code=sample&state=${state}&redirect=elsewhere`);
  const relay = await previewCallback(req, DB);
  const location = relay?.headers.get("location");
  expect(location).toBe(`${origin}/api/discord/callback?state=${state}&code=sample`);
  expect((await f.call(String(location), "GET")).headers.get("location")).toContain("linked");
  expect((await previewCallback(req, DB))?.status).toBe(400);
  expect(await linked(DB, owner)).toBeNull();
  const link = await linked(DB, key);
  expect(link?.member).toBe(`pr-42:${member}`);
  expect((await f.call("/api/sessions?private")).status).toBe(409);
  f.service.DISCORD_RESEARCH_CHANNEL = staff;
  const session = await (await f.call("/api/sessions?private")).json<Session>();
  expect(session.restricted).toBe(true);
  const scope = new DiscordScope(f.bindings, session.id, owner, signal, login);
  const access = await scope.readAccess();
  await withDiscord(access, signal, async (tools) => {
    expect(await tools.call("list_channels", {})).not.toContain("public");
    await expect(tools.call("list_members", { role: "admin" })).rejects.toThrow();
    expect(await tools.call("read_messages", { channel: staff })).toContain("example");
  });
  expect(
    await DB.prepare("SELECT channel FROM discord_sources WHERE session=?")
      .bind(session.id)
      .first("channel"),
  ).toBe(staff);
  f.revoke();
  expect(await scope.allowed()).toBe(false);
  expect((await f.call("/api/discord/unlink")).ok).toBe(true);
  expect(await linked(DB, key)).toBeNull();
  await expect(access.remote?.("list_channels", {})).rejects.toThrow();
});
it("limits private reads to a single message without fetching neighboring messages or threads", async () => {
  const f = fixture();
  const target = "100000000000000084";
  const version = crypto.randomUUID();
  await DB.prepare("INSERT INTO discord_links(owner,member,version) VALUES (?,?,?)")
    .bind(`pr-42:${owner}`, `pr-42:${member}`, version)
    .run();
  const { access, check } = previewRead(f.DISCORD_READ, login, signal, {
    owner,
    version,
    channels: [staff],
  });
  for (const invalid of [
    `${staff}/`,
    `${staff}/bad`,
    `all/${target}`,
    `${staff}/${target}/${target}`,
  ]) {
    f.service.DISCORD_RESEARCH_CHANNEL = invalid;
    await expect(check()).rejects.toThrow();
  }
  f.service.DISCORD_RESEARCH_CHANNEL = `${staff}/${target}`;
  await expect(access.remote?.("list_threads", {})).rejects.toThrow();
  await expect(
    access.remote?.("read_messages", { channel: staff, anchor: general }),
  ).rejects.toThrow();
  await expect(access.remote?.("read_messages", { channel: general })).rejects.toThrow();
  expect(await access.remote?.("read_messages", { channel: staff })).toContain("one example");
  expect(f.calls.some((r) => r.url.endsWith("/channels"))).toBe(false);
  f.service.DISCORD_RESEARCH_CHANNEL = "all";
  expect(await access.remote?.("read_messages", { channel: staff, anchor: target })).toContain(
    "one example",
  );
  expect(f.calls.some((r) => r.url.endsWith("/channels"))).toBe(false);
  const urls = f.calls.map((r) => r.url).filter((url) => /\/(messages|threads)/.test(url));
  expect(urls).toEqual(
    Array(2).fill(`https://discord.com/api/v10/channels/${staff}/messages/${target}`),
  );
});
it("only forwards supported production paths to Discord without forwarding caller headers", async () => {
  const { calls } = fixture();
  const service = {
    fetch: (url: string, init: RequestInit) => productionDiscord(new Request(url, init), "fixture"),
  } as unknown as Fetcher;
  const discord = new Discord({ preview: false, token: service }, signal);
  expect((await discord.list()).map((c) => c.id)).toEqual([general]);
  await discord.request(`/channels/${general}/messages`, { content: "approved" });
  expect(calls.at(-1)?.method).toBe("POST");
  expect(await calls.at(-1)?.json()).toEqual({ content: "approved" });
  for (const url of [
    "https://example.org/api/v10/users/@me",
    "https://discord.com/api/v10/guilds/123/roles",
    "https://discord.com/api/v10/users/@me/guilds",
  ])
    expect((await service.fetch(url)).status).toBe(403);
  expect(calls).toHaveLength(3);
});
