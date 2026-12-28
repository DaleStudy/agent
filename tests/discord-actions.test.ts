import { afterEach, expect, it, vi } from "vitest";
import { discordGuild, type IssueProposal } from "../src/protocol";
import { postDiscord, withDiscord } from "../src/server/discord";

const channel = "1280152682044063837";
const message = "100000000000000101";
const thread = "100000000000000015";
const signal = new AbortController().signal;
const draft = (name: string, args: Record<string, unknown>) =>
  withDiscord({ preview: false, token: "test" }, signal, async (tools) => {
    const { body, destination } = JSON.parse(await tools.call(name, args));
    return {
      request: "요청",
      body,
      discord: destination,
      state: "ready",
      revision: crypto.randomUUID(),
      board: false,
      repo: "",
      draftOnly: false,
    } satisfies IssueProposal;
  });
function fixture(type = 0) {
  const state = { reacted: false, duplicate: false, content: "원문", locked: false };
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === "PUT") return new Response(null, { status: 204 });
    if (init.method === "POST")
      return Response.json(
        url.endsWith("/threads")
          ? { id: thread, type: 11, parent_id: channel, guild_id: discordGuild }
          : { id: message, channel_id: thread },
      );
    if (url.endsWith("/roles")) return Response.json([{ id: discordGuild, permissions: "66560" }]);
    if (url.endsWith("/channels"))
      return Response.json([{ id: channel, type, name: "design", permission_overwrites: [] }]);
    if (url.includes("/threads/"))
      return Response.json({
        threads: state.duplicate
          ? [{ id: thread, type: 11, name: "새 주제", parent_id: channel, guild_id: discordGuild }]
          : [],
        has_more: false,
      });
    if (url.endsWith(`/messages/${message}`))
      return Response.json({
        id: message,
        channel_id: channel,
        content: state.content,
        reactions: [{ emoji: { name: "👍" }, me: state.reacted }],
      });
    throw new Error("unexpected request");
  });
  vi.stubGlobal("fetch", fetcher);
  return { state, writes: () => fetcher.mock.calls.filter(([, init]) => init.method !== "GET") };
}
afterEach(() => vi.unstubAllGlobals());
it("binds a reaction to the reviewed public message and encodes the emoji on approval", async () => {
  const { writes } = fixture();
  const issue = await draft("draft_reaction", { channel, message, emoji: "👍" });
  expect(issue.discord.action).toMatchObject({
    kind: "reaction",
    original: { id: message, content: "원문" },
    emoji: "👍",
  });
  expect(writes()).toEqual([]);
  expect(await postDiscord(issue, "test")).toBe(message);
  expect(writes()).toEqual([
    [
      `https://discord.com/api/v10/channels/${channel}/messages/${message}/reactions/%F0%9F%91%8D/@me`,
      expect.objectContaining({ method: "PUT", body: undefined }),
    ],
  ]);
});
it("rejects a duplicate reaction, changed message, and invalid emoji before any write", async () => {
  const { state, writes } = fixture();
  const issue = await draft("draft_reaction", { channel, message, emoji: "👍" });
  state.reacted = true;
  await expect(postDiscord(issue, "test")).rejects.toThrow(/이미/);
  state.reacted = false;
  state.content = "수정";
  await expect(postDiscord(issue, "test")).rejects.toThrow();
  await expect(draft("draft_reaction", { channel, message, emoji: "../x" })).rejects.toThrow();
  expect(writes()).toEqual([]);
});
it.each([0, 15])(
  "creates a public thread and its reviewed body for channel type %i",
  async (type) => {
    const { state, writes } = fixture(type);
    const input = { channel, title: "새 주제", body: "안내 @everyone" };
    const issue = await draft("draft_thread", input);
    expect(writes()).toEqual([]);
    state.duplicate = true;
    await expect(postDiscord(issue, "test")).rejects.toThrow(/이미/);
    expect(writes()).toEqual([]);
    state.duplicate = false;
    expect(await postDiscord(issue, "test")).toBe(thread);
    const requests = writes();
    expect(requests).toHaveLength(type === 15 ? 1 : 2);
    expect(requests[0][0]).toMatch(/\/threads$/);
    const create = JSON.parse(String(requests[0][1].body));
    expect(create.name).toBe(input.title);
    if (type === 0) expect(create.type).toBe(11);
    const post = type === 15 ? create.message : JSON.parse(String(requests[1][1].body));
    expect(post).toMatchObject({ content: input.body, allowed_mentions: { parse: [] } });
  },
);

it("keeps the thread link if sending its first message fails and never retries a write", async () => {
  const { writes } = fixture();
  const issue = await draft("draft_thread", { channel, title: "첫 글", body: "안내" });
  const original = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
    url.endsWith("/messages") ? new Response(null, { status: 403 }) : original(url, init),
  );
  await expect(postDiscord(issue, "test")).rejects.toMatchObject({ id: thread });
  expect(writes()).toHaveLength(1);
});
