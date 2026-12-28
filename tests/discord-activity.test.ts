import { afterEach, expect, it, vi } from "vitest";
import { discordGuild } from "../src/protocol";
import { withDiscord } from "../src/server/discord";

const forum = "1513687699729416232";
const author = "100000000000000901";
const other = "100000000000000902";
const role = "100000000000000903";
const signal = new AbortController().signal;
const topics = ["100000000000000011", "100000000000000012", "100000000000000013"];
const topic = (id: string, date = "2026-12-01T00:00:00Z") => ({
  id,
  parent_id: forum,
  type: 11,
  guild_id: discordGuild,
  name: "글",
  owner_id: author,
  thread_metadata: { archived: id !== topics[0], create_timestamp: date, archive_timestamp: date },
});
function mock(read: (url: URL) => unknown, type = 15) {
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    expect(init?.method).toBe("GET");
    const url = new URL(input);
    if (url.pathname.endsWith("/roles"))
      return Response.json([
        { id: discordGuild, permissions: "66560", name: "@everyone" },
        { id: role, name: "코치" },
      ]);
    if (url.pathname.endsWith("/channels"))
      return Response.json([{ id: forum, type, name: "포럼", permission_overwrites: [] }]);
    const value = read(url);
    return value instanceof Response ? value : Response.json(value);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
const call = (name: string, args: Record<string, unknown>) =>
  withDiscord({ preview: false, token: "test" }, signal, async (tools) =>
    JSON.parse(await tools.call(name, args)),
  );
afterEach(() => vi.unstubAllGlobals());
it("deduplicates public active and archived posts, filters by KST day and author and counts human replies only", async () => {
  const fetcher = mock(({ pathname, searchParams }) => {
    if (pathname.endsWith("/active"))
      return { threads: [topic(topics[0]), { ...topic(topics[2]), type: 12 }] };
    if (pathname.endsWith("/public"))
      return searchParams.has("before")
        ? {
            threads: [
              topic(topics[1]),
              topic(topics[2], "2026-12-01T15:00:00Z"),
              { ...topic("100000000000000014"), owner_id: other },
            ],
            has_more: false,
          }
        : { threads: [topic(topics[0]), topic(topics[1])], has_more: true };
    const channel = pathname.split("/")[4];
    if (pathname.endsWith("/messages")) {
      const reply = { channel_id: channel, author: { id: other }, type: 19 };
      if (searchParams.has("before")) return [{ ...reply, id: "200000000000000004" }];
      return Array.from({ length: 100 }, (_, i) => ({
        ...reply,
        id: String(200000000000000000n + BigInt(i)),
        author: { id: i === 0 ? author : other, bot: i === 1 },
        type: i === 2 ? 18 : 19,
      }));
    }
    return {
      channel_id: channel,
      id: channel,
      author: { id: author, username: "민지" },
      reactions: [{ emoji: { name: "👍" }, count: 3 }],
    };
  });
  const result = await call("list_posts", {
    channel: forum,
    from: "2026-12-01",
    until: "2026-12-01",
    author,
  });
  expect(result.partial).toBe(false);
  expect(result.posts.map((p: { id: string }) => p.id).sort()).toEqual(topics.slice(0, 2));
  expect(result.posts[0]).toMatchObject({
    created: "2026-12-01T09:00:00.000+09:00",
    replies: 97,
    reactions: [{ emoji: "👍", count: 3 }],
    author: { id: author, name: "민지" },
  });
  expect(fetcher.mock.calls.filter(([u]) => u.includes("before="))).toHaveLength(3);
});

it("flags incomplete archived results when the cursor cannot advance", async () => {
  mock(({ pathname }) =>
    pathname.endsWith("/active") ? { threads: [] } : { threads: [], has_more: true },
  );
  expect(await call("list_posts", { channel: forum })).toMatchObject({ partial: true, posts: [] });
});
it("selects a role by name, separates namesakes over pages and returns only display names and ids", async () => {
  const fetcher = mock(({ searchParams }) => {
    const member = (id: string) => ({
      user: { id, username: "login", email: "secret", global_name: "민지" },
      roles: [role],
    });
    if (searchParams.has("after")) return [member(author), member(other)];
    return Array.from({ length: 1000 }, (_, i) =>
      i === 999
        ? member(author)
        : { user: { id: String(90000000000000000n + BigInt(i)), username: "anon" }, roles: [] },
    );
  });
  expect(await call("list_members", { role: "코치" })).toMatchObject({
    members: [
      { id: author, name: "민지" },
      { id: other, name: "민지" },
    ],
    partial: false,
  });
  expect(fetcher.mock.calls.at(-1)?.[0]).toContain(`after=${author}`);
  expect(JSON.stringify(await call("list_members", { role }))).not.toMatch(
    /secret|login|username|roles/,
  );
});
it("distinguishes an unknown role from denied member access and refuses another guild", async () => {
  const fetcher = mock(() => new Response(null, { status: 403 }));
  await expect(call("list_members", { role: "없는 역할" })).rejects.toThrow(/찾지 못/);
  await expect(call("list_members", { role, guild: other })).rejects.toThrow();
  expect(fetcher.mock.calls.every(([url]) => !url.includes("/members"))).toBe(true);
  await expect(call("list_members", { role })).rejects.toThrow(/권한/);
});

it("keeps reaction counts on a message without returning member profiles", async () => {
  const thread = topics[0];
  mock(({ pathname }) =>
    pathname.includes("/messages")
      ? [
          {
            channel_id: thread,
            id: thread,
            author: { username: "민지", email: "private" },
            content: "글",
            reactions: [{ emoji: { name: "👍" }, count: 4, me: false }],
          },
        ]
      : topic(thread),
  );
  const rows = await call("read_messages", { channel: thread, anchor: thread });
  expect(rows[0].reactions).toEqual([{ emoji: { name: "👍" }, count: 4 }]);
  expect(rows[0].author).toEqual({ username: "민지" });
});

it("uses the first message of a standalone public text thread when there is no parent message", async () => {
  const root = {
    id: "200000000000000000",
    type: 0,
    channel_id: topics[0],
    content: "topic",
    author: { id: author, username: "민지" },
  };
  mock(({ pathname, searchParams }) => {
    if (pathname.endsWith("/active")) return { threads: [topic(topics[0])] };
    if (pathname.endsWith("/public")) return { threads: [], has_more: false };
    if (pathname.endsWith("/messages"))
      return searchParams.has("after")
        ? [root]
        : [root, { ...root, id: "200000000000000001", author: { id: other } }];
    return new Response(null, { status: 404 });
  }, 0);
  const result = await call("list_posts", { channel: forum });
  expect(result.posts).toMatchObject([{ room: topics[0], message: root.id, replies: 1 }]);
});
