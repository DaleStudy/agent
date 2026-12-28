import { z } from "zod";
import { discordGuild } from "../protocol";
import type { Discord } from "./discord";
import { type Channel, DiscordDenied, DiscordMissing, examplePost, id } from "./discord-data";

export function koreaTime(time: number) {
  return new Date(time + 9 * 3600000).toISOString().replace("Z", "+09:00");
}

export const postQuery = z.strictObject({
  channel: id,
  from: z.iso.date().optional(),
  until: z.iso.date().optional(),
  author: z.string().trim().min(1).max(80).optional(),
});
const person = z.object({ id, username: z.string(), global_name: z.string().nullish() });
export const reaction = z.object({
  emoji: z.object({ name: z.string().nullable(), id: id.nullish() }),
  count: z.number().int().nonnegative(),
});
const original = z.object({
  id,
  channel_id: id,
  author: person,
  content: z.string().optional(),
  reactions: z.array(reaction).default([]),
});
const replies = z.array(
  z.object({
    id,
    channel_id: id,
    type: z.number(),
    author: z.object({ id, bot: z.boolean().optional() }),
    webhook_id: id.optional(),
  }),
);

async function comments(discord: Discord, thread: string, owner: string, root: string) {
  const seen = new Set<string>();
  let before: string | undefined;
  let count = 0;
  for (let i = 0; i < 3; i++) {
    const params = new URLSearchParams({ limit: "100" });
    if (before) params.set("before", before);
    const page = replies.parse(await discord.request(`/channels/${thread}/messages?${params}`));
    for (const m of page) {
      if (m.channel_id !== thread) throw new DiscordDenied();
      if (
        !seen.has(m.id) &&
        m.id !== root &&
        [0, 19].includes(m.type) &&
        !m.author.bot &&
        !m.webhook_id &&
        m.author.id !== owner
      )
        count++;
      seen.add(m.id);
    }
    if (page.length < 100) return { replies: count, partial: false };
    if (before === page.at(-1)?.id) break;
    before = page.at(-1)?.id;
  }
  return { replies: count, partial: true };
}

function created(t: Channel) {
  return t.thread_metadata?.create_timestamp
    ? Date.parse(t.thread_metadata.create_timestamp)
    : Number(BigInt(t.id) >> 22n) + 1420070400000;
}

async function firstPost(discord: Discord, t: Channel, parent: Channel) {
  const forum = [15, 16].includes(parent.type);
  const room = forum ? t.id : parent.id;
  if (discord.access.preview) {
    if (t.id === examplePost.id) return original.parse(examplePost);
    const [first] = await discord.messages(t.id, 1);
    return original.parse({ ...first, author: { ...first.author, id: examplePost.author.id } });
  }
  try {
    const root = original.parse(await discord.request(`/channels/${room}/messages/${t.id}`));
    if (root.id !== t.id || root.channel_id !== room) throw new DiscordDenied();
    return root;
  } catch (error) {
    if (forum || !(error instanceof DiscordMissing)) throw error;
    const [first] = original
      .array()
      .parse(await discord.request(`/channels/${t.id}/messages?after=0&limit=1`));
    if (!first || first.channel_id !== t.id || first.author.id !== t.owner_id)
      throw new DiscordDenied();
    return first;
  }
}

export async function listPosts(discord: Discord, q: z.infer<typeof postQuery>) {
  const start = q.from ? Date.parse(`${q.from}T00:00:00+09:00`) : 0;
  const end = q.until ? Date.parse(`${q.until}T00:00:00+09:00`) + 86400000 : Infinity;
  if (start >= end) throw new DiscordDenied("기간의 시작일과 종료일을 확인해 주세요.");
  const parent = (await discord.list()).find(
    (c) => c.id === q.channel && [0, 5, 15, 16].includes(c.type),
  );
  if (!parent) throw new DiscordDenied();
  const scan = await discord.scanThreads(parent.id, start);
  const posts = [];
  let partial = scan.partial;
  let checked = 0;
  for (const t of scan.items.sort((a, b) => created(b) - created(a))) {
    const time = created(t);
    if (!Number.isFinite(time)) {
      partial = true;
      continue;
    }
    if (time < start || time >= end) continue;
    if (q.author && id.safeParse(q.author).success && t.owner_id && q.author !== t.owner_id)
      continue;
    if (checked++ >= 10) {
      partial = true;
      break;
    }
    try {
      const root = await firstPost(discord, t, parent);
      const author = { id: root.author.id, name: root.author.global_name || root.author.username };
      if (q.author && ![author.id, author.name, root.author.username].includes(q.author)) continue;
      const stats = discord.access.preview
        ? { replies: 2, partial: false }
        : await comments(discord, t.id, author.id, root.id);
      partial ||= stats.partial;
      posts.push({
        id: t.id,
        room: root.channel_id,
        message: root.id,
        excerpt: root.content?.slice(0, 240),
        title: t.name,
        author,
        created: koreaTime(time),
        archived: !!t.thread_metadata?.archived,
        reactions: root.reactions.map(({ emoji, count }) => ({
          emoji: emoji.id ? `${emoji.name}:${emoji.id}` : emoji.name,
          count,
        })),
        ...stats,
      });
    } catch (error) {
      if (!(error instanceof DiscordDenied) || error.message) throw error;
      partial = true;
    }
  }
  return { posts, partial };
}

const members = z.array(z.object({ user: person, nick: z.string().nullish(), roles: z.array(id) }));
export const memberQuery = z.strictObject({
  role: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(80).optional(),
});
export async function listMembers(discord: Discord, input: z.infer<typeof memberQuery>) {
  const roles = await discord.roles();
  const matches = roles.filter((r) => r.id === input.role || r.name === input.role);
  if (!matches.length)
    throw new DiscordDenied("해당 역할을 찾지 못했어요. 역할 이름이나 ID를 확인해 주세요.");
  if (matches.length !== 1)
    throw new DiscordDenied("같은 이름의 역할이 여러 개예요. 역할 ID로 선택해 주세요.");
  const role = matches[0];
  const selected = new Map<string, string>();
  let after: string | undefined;
  let partial = true;
  for (let i = 0; i < 5; i++) {
    const params = new URLSearchParams({ limit: "1000" });
    if (after) params.set("after", after);
    const rows = discord.access.preview
      ? ["100000000000000901", "100000000000000902"].map((id) => ({
          user: { id, username: "민지", global_name: null },
          roles: [role.id],
          nick: null,
        }))
      : members.parse(await discord.request(`/guilds/${discordGuild}/members?${params}`));
    for (const row of rows) {
      if (!row.roles.includes(role.id)) continue;
      const name = row.nick || row.user.global_name || row.user.username;
      if (!input.name || [name, row.user.id].includes(input.name)) selected.set(row.user.id, name);
    }
    if (rows.length < 1000) {
      partial = false;
      break;
    }
    const next = rows.at(-1)?.user.id;
    if (!next || next === after) break;
    after = next;
  }
  return {
    role,
    total: selected.size,
    members: Array.from(selected, ([id, name]) => ({ id, name })).slice(0, 60),
    partial: partial || selected.size > 60,
  };
}
