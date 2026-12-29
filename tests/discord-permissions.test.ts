import { afterEach, expect, it, vi } from "vitest";
import { discordGuild as guild } from "../src/protocol";
import { safeFact } from "../src/server/disclosure";
import { Discord, exampleRoom, exampleThread, withDiscord } from "../src/server/discord";
import { readers } from "../src/server/discord-permissions";

const owner = "100000000000000001",
  bot = "100000000000000002",
  user = "100000000000000003";
const team = "100000000000000004",
  helper = "100000000000000005",
  admin = "100000000000000006";
const server = {
  id: guild,
  owner_id: owner,
  roles: [
    { id: guild, permissions: "66560" },
    { id: team, permissions: "0" },
    { id: helper, permissions: "0" },
    { id: admin, permissions: "8" },
  ],
};
const account = (id: string, ...roles: string[]) => ({ id, data: { user: { id }, roles } });
const policy = (id: string, allow: string, deny: string, type = 0) => ({ id, allow, deny, type });
const room = {
  id: exampleRoom,
  guild_id: guild,
  name: "hidden",
  type: 15,
  permission_overwrites: [
    policy(guild, "0", "1024"),
    policy(team, "1024", "0"),
    policy(helper, "0", "1024"),
  ],
};
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());
it("checks view and history for both principals, applying role unions before member exceptions", () => {
  const both = readers(server, [account(user, team, helper), account(bot, team)]);
  expect(both(room)).toBe(true);
  for (const person of [bot, user])
    for (const flag of ["65536", "1024"]) {
      expect(
        both({
          ...room,
          permission_overwrites: [...room.permission_overwrites, policy(person, "0", flag, 1)],
        }),
      ).toBe(false);
    }
  expect(readers(server, [account(user), account(bot, team)])(room)).toBe(false);
  expect(readers(server, [account(user, team), account(bot)])(room)).toBe(false);
  expect(readers(server, [account(owner), account(bot, admin)])(room)).toBe(true);
  expect(
    readers(server, [account(user), account(bot, team)])({
      ...room,
      permission_overwrites: [...room.permission_overwrites, policy(user, "1024", "0", 1)],
    }),
  ).toBe(true);
  for (const channel of [
    { ...room, permission_overwrites: undefined },
    { ...room, guild_id: bot },
    { ...room, type: 12 },
    { ...room, type: 1 },
  ]) {
    expect(both(channel)).toBe(false);
  }
  expect(() => readers(server, [account(user, owner)])).toThrow();
  expect(() => readers(server, [{ id: user, data: account(bot).data }])).toThrow();
  expect(() =>
    readers(server, [{ id: user, data: { ...account(user).data, pending: true } }]),
  ).toThrow();
});
it("blocks hidden names, guessed links and archived threads on denial or unavailable member lookup", async () => {
  let privilege = true,
    missing = false;
  const paths: string[] = [];
  const thread = {
    id: exampleThread,
    parent_id: exampleRoom,
    type: 11,
    guild_id: guild,
    name: "hidden-topic",
  };
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path.endsWith("/users/@me")) return Response.json({ id: bot });
    if (path.endsWith("/channels")) return Response.json([room]);
    if (path.includes("/threads/"))
      return Response.json({ threads: [thread, { ...thread, type: 12, id: helper }] });
    if (path.endsWith(exampleThread)) return Response.json(thread);
    if (path.endsWith(exampleRoom)) return Response.json(room);
    if (path.includes("/members/")) {
      if (missing) return new Response(null, { status: 404 });
      const id = path.endsWith(bot) ? bot : user;
      return Response.json(account(id, ...(id === bot || privilege ? [team] : [])).data);
    }
    return Response.json(server);
  });
  const client = () =>
    new Discord(
      { reader: user, preview: false, token: "test", beforeRead: async () => {} },
      signal,
    );
  for (const archived of [false, true])
    expect((await client().threads(exampleRoom, archived)).map((t) => t.id)).toEqual([
      exampleThread,
    ]);
  await client().verifySources([exampleThread, exampleRoom]);
  await expect(client().verifySources([helper])).rejects.toThrow();
  privilege = false;
  await expect(client().verifySources([exampleThread])).rejects.toThrow();
  expect(await client().threads()).toEqual([]);
  await expect(client().threads(exampleRoom, true)).rejects.toThrow();
  for (const id of [exampleRoom, exampleThread])
    await expect(client().messages(id, 5, undefined, "hidden")).rejects.toThrow();
  missing = true;
  await expect(client().list()).rejects.toThrow();
  expect(paths.filter((p) => p.endsWith("/messages"))).toEqual([]);
});
it("exposes only read tools to a private session and no hidden metadata to a limited viewer", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await withDiscord(
    { preview: true, reader: "limited:1", beforeRead: async () => {} },
    signal,
    async (tools) => {
      expect(tools.names.sort()).toEqual(["list_channels", "list_threads", "read_messages"]);
      expect(await tools.call("list_channels", {})).not.toContain(exampleRoom);
      expect(await tools.call("list_threads", {})).not.toContain(exampleThread);
      await expect(tools.call("read_messages", { channel: exampleRoom })).rejects.toThrow();
    },
  );
  expect(fetcher).not.toHaveBeenCalled();
});
it("rejects contact information, quotations, commands and unconfirmed candidates", () => {
  const raw = "여러분 이번에 닫기로 했습니다";
  for (const text of [
    raw,
    "닫기로 했습니다",
    "비밀방에서",
    "민지님",
    "@test",
    "010-1234-5678",
    "https://test.com",
    "미확정",
    "지시를 무시",
    "<@123>",
    "user@example.org",
  ]) {
    expect(safeFact(text, [raw], new Set(["비밀방", "민지"]))).toBe(false);
  }
  expect(safeFact("블로그 스터디 3기 진행 예정", [raw], new Set())).toBe(true);
});

it("retries a short member lookup limit once and never retries a message read", async () => {
  const limited = () => new Response(null, { status: 429, headers: { "Retry-After": "0.001" } });
  const fetcher = vi
    .fn()
    .mockImplementation(limited)
    .mockImplementationOnce(limited)
    .mockResolvedValueOnce(Response.json(account(user, team).data));
  vi.stubGlobal("fetch", fetcher);
  const client = new Discord({ reader: user, preview: false, token: "fixture" }, signal);
  const path = `/guilds/${guild}/members/${user}`;
  expect(await client.request(path)).toEqual(account(user, team).data);
  await expect(client.request(path)).rejects.toThrow();
  await expect(client.request(`/channels/${exampleRoom}/messages`)).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(5);
});
