import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { discordGuild, type IssueProposal } from "../protocol";
import {
  action,
  executeAction,
  reactionDraft,
  reactionInput,
  threadDraft,
  threadInput,
} from "./discord-actions";
import { listMembers, listPosts, memberQuery, postQuery, reaction } from "./discord-activity";
import {
  type Channel,
  channel,
  channels,
  DiscordDenied,
  DiscordMissing,
  examplePost,
  id,
} from "./discord-data";

import { readers } from "./discord-permissions";

export { DiscordDenied } from "./discord-data";
export const message = z.object({
  id,
  channel_id: id,
  author: z.object({ username: z.string() }),
  content: z.string(),
  timestamp: z.string().optional(),
  reactions: z.array(reaction).optional(),
});
export const target = z.object({
  channel: id,
  name: z.string(),
  reply: id.optional(),
  archived: z.boolean().optional(),
  action: action.optional(),
});
function publicThread(thread: Channel, parents: Channel[]) {
  return (
    [10, 11].includes(thread.type) &&
    thread.guild_id === discordGuild &&
    parents.some((p) => p.id === thread.parent_id)
  );
}
function publiclyReadable(room: Channel, base: bigint) {
  if (!room.permission_overwrites) return false;
  const everyone = room.permission_overwrites.find((o) => o.id === discordGuild);
  const permissions = everyone ? (base & ~BigInt(everyone.deny)) | BigInt(everyone.allow) : base;
  const connect = [2, 13].includes(room.type) ? 1n << 20n : 0n;
  const viewAndReadHistory = (1n << 10n) | (1n << 16n) | connect;
  return (permissions & viewAndReadHistory) === viewAndReadHistory;
}
const sample = "1280152682044063837";
const thread = "100000000000000011";
const examples: Channel[] = [
  { id: sample, name: "디자인시스템", type: 0 },
  { id: "1229860988170403901", name: "리트코드", type: 0 },
  { id: "1513687699729416232", name: "블로그-스터디", type: 15 },
];
export const exampleRoom = "100000000000000991";
export const exampleThread = "100000000000000992";
export type Access = {
  preview: boolean;
  token?: string | Fetcher;
  remote?: DiscordTools["call"];
  reader?: string;
  channel?: string;
  beforeRead?: (room: string) => Promise<void>;
};
export function botFetch(token: string, url: string, init: RequestInit) {
  return fetch(url, {
    ...init,
    headers: {
      Authorization: `Bot ${token.trim()}`,
      "Content-Type": "application/json",
      "User-Agent": "DiscordBot (https://github.com/DaleStudy/agent, 1.0)",
    },
    redirect: "manual",
    cache: "no-store",
  });
}
export class Discord {
  private channels?: Channel[];
  private readonly channelId?: string;
  private readonly messageId?: string;
  private roleData?: unknown;
  async roles() {
    if (this.access.preview)
      return [
        { id: "100000000000000903", name: "코치" },
        { id: "100000000000000904", name: "스터디원" },
      ];
    this.roleData ??= await this.request(`/guilds/${discordGuild}/roles`);
    return z
      .array(z.object({ id, name: z.string() }))
      .parse(this.roleData)
      .filter((r) => r.id !== discordGuild);
  }
  constructor(
    readonly access: Access,
    private signal: AbortSignal,
  ) {
    [this.channelId, this.messageId] = access.channel?.split("/") ?? [];
  }
  async request(path: string, body?: unknown, method = body ? "POST" : "GET") {
    if ((this.access.reader && method !== "GET") || this.access.preview || !this.access.token)
      throw new DiscordDenied();
    const bot = this.access.token;
    const url = `https://discord.com/api/v10${path}`;
    const init: RequestInit = {
      method,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(10000)]),
    };
    const send = () => (typeof bot === "string" ? botFetch(bot, url, init) : bot.fetch(url, init));
    let response = await send();
    if (
      this.access.reader &&
      method === "GET" &&
      response.status === 429 &&
      path.startsWith(`/guilds/${discordGuild}/members/`)
    ) {
      const seconds = Number(response.headers.get("retry-after"));
      if (seconds > 0 && seconds <= 2) {
        await response.body?.cancel();
        await new Promise((resolve) => setTimeout(resolve, Math.ceil(seconds * 1000)));
        this.signal.throwIfAborted();
        response = await send();
      }
    }
    if (!response.ok) {
      if (response.status === 404) throw new DiscordMissing();
      if (response.status === 401)
        throw new DiscordDenied("Discord 봇 인증에 실패했어요. 운영 연결 설정을 확인해 주세요.");
      if (response.status === 403)
        throw new DiscordDenied("Discord 봇에 이 자료를 조회하거나 게시할 권한이 없어요.");
      if (response.status === 429)
        throw new DiscordDenied("Discord 요청 한도에 도달했어요. 잠시 후 다시 시도해 주세요.");
      if (response.status >= 400 && response.status < 500) throw new DiscordDenied();
      throw new Error("Discord 응답을 확인할 수 없어요.");
    }
    if (response.status === 204) return;
    return response.json<unknown>();
  }
  private async permissions() {
    const [server, bot] = await Promise.all([
      this.request(`/guilds/${discordGuild}`),
      this.request("/users/@me").then((value) => z.object({ id }).parse(value)),
    ]);
    const accounts = await Promise.all(
      [id.parse(this.access.reader), bot.id].map(async (id) => ({
        id,
        data: await this.request(`/guilds/${discordGuild}/members/${id}`),
      })),
    );
    const readable = readers(server, accounts);
    return (room: Channel) =>
      (!this.channelId || this.channelId === "all" || room.id === this.channelId) && readable(room);
  }
  private async room(value: string) {
    const found = channel.safeParse(await this.request(`/channels/${id.parse(value)}`)).data;
    if (!found || found.id !== value) throw new DiscordDenied();
    return found;
  }
  private async source(value: string, allowed: (room: Channel) => boolean) {
    if (this.messageId && value !== this.channelId) throw new DiscordDenied();
    const room = await this.room(value);
    if (allowed(room)) return room;
    if (
      !this.messageId &&
      room.guild_id === discordGuild &&
      [10, 11].includes(room.type) &&
      room.parent_id &&
      allowed(await this.room(room.parent_id))
    )
      return room;
    throw new DiscordDenied();
  }
  async verifySources(values: string[]) {
    if (this.access.preview) {
      for (const value of values) await this.resolve(value);
      return;
    }
    const allowed = await this.permissions();
    for (const value of new Set(values)) await this.source(value, allowed);
  }
  async list() {
    if (this.channels) return this.channels;
    if (this.access.preview)
      return this.access.reader?.startsWith("allowed:")
        ? [...examples, { id: exampleRoom, name: "운영진", type: 0 }]
        : examples;
    if (this.access.reader) {
      const [allowed, rooms] = await Promise.all([
        this.permissions(),
        this.channelId && this.channelId !== "all"
          ? this.room(this.channelId).then((room) => [room])
          : this.request(`/guilds/${discordGuild}/channels`),
      ]);
      this.channels = channels.parse(rooms).filter(allowed);
      return this.channels;
    }
    const [data, roles] = await Promise.all([
      this.request(`/guilds/${discordGuild}/channels`),
      this.request(`/guilds/${discordGuild}/roles`),
    ]);
    this.roleData = roles;
    const everyone = z
      .array(
        z
          .object({ id, permissions: z.string().regex(/^\d+$/) })
          .optional()
          .catch(undefined),
      )
      .parse(roles)
      .find((r) => r?.id === discordGuild);
    if (!everyone) throw new DiscordDenied("서버 기본 역할의 권한을 확인할 수 없어요.");
    this.channels = channels
      .parse(data)
      .filter(
        (c) =>
          publiclyReadable(c, BigInt(everyone.permissions)) &&
          [0, 2, 5, 13, 15, 16].includes(c.type) &&
          (!c.guild_id || c.guild_id === discordGuild),
      );
    return this.channels;
  }
  async threadPage(parent?: string, archived = false, before?: string) {
    if (this.messageId) throw new DiscordDenied();
    const parents = (await this.list()).filter((p) => !parent || p.id === parent);
    if ((parent && !parents.length) || (archived && !parent)) throw new DiscordDenied();
    if (this.access.preview) {
      const rows: Channel[] = [
        { id: thread, type: 11, name: "버튼 접근성", parent_id: sample },
        {
          id: examplePost.id,
          type: 11,
          name: "첫 글",
          parent_id: "1513687699729416232",
          owner_id: examplePost.author.id,
          thread_metadata: { archived: false, create_timestamp: new Date().toISOString() },
        },
      ];
      return {
        items: (archived
          ? []
          : [...rows, { id: exampleThread, type: 11, name: "모집 공지", parent_id: exampleRoom }]
        ).filter((t) => parents.some((p) => p.id === t.parent_id)),
        more: false,
        cursor: undefined,
        partial: false,
      };
    }
    const params = new URLSearchParams({ limit: "100" });
    if (before) params.set("before", before);
    const data = z
      .object({ threads: z.array(z.unknown()), has_more: z.boolean().optional() })
      .parse(
        await this.request(
          archived
            ? `/channels/${parent}/threads/archived/public?${params}`
            : `/guilds/${discordGuild}/threads/active`,
        ),
      );
    const rows = channels.parse(data.threads);
    return {
      items: rows.filter((t) => publicThread(t, parents)),
      more: archived && !!data.has_more,
      cursor: rows.at(-1)?.thread_metadata?.archive_timestamp,
      partial: rows.length !== data.threads.length,
    };
  }
  async threads(parent?: string, archived = false) {
    return (await this.threadPage(parent, archived)).items;
  }
  async scanThreads(parent: string, from = 0) {
    const active = await this.threadPage(parent);
    const all = new Map(active.items.map((t) => [t.id, t]));
    let partial = active.partial;
    let before: string | undefined;
    for (let i = 0; i < 5; i++) {
      const page = await this.threadPage(parent, true, before);
      for (const t of page.items) if (!all.has(t.id)) all.set(t.id, t);
      partial ||= page.partial;
      if (!page.more || (page.cursor && Date.parse(page.cursor) < from))
        return { items: [...all.values()], partial };
      if (!page.cursor || page.cursor === before) break;
      before = page.cursor;
    }
    return { items: [...all.values()], partial: true };
  }
  async resolve(value: string): Promise<Channel> {
    if (this.access.reader && !this.access.preview && !this.channels)
      return this.source(value, await this.permissions());
    const rooms = await this.list();
    const root = rooms.find((c) => c.id === value);
    if (root) return root;
    if (this.messageId) throw new DiscordDenied();
    if (this.access.preview) {
      const item = (await this.threads()).find((t) => t.id === value);
      if (!item) throw new DiscordDenied();
      return item;
    }
    const found = await this.room(value);
    if (!publicThread(found, rooms)) throw new DiscordDenied();
    return found;
  }
  async messages(value: string, limit: number, anchor?: string, query?: string) {
    if (this.access.reader) {
      if (!this.access.beforeRead) throw new DiscordDenied();
      await this.access.beforeRead(value);
    }
    const room = await this.resolve(value);
    if ([15, 16].includes(room.type)) throw new DiscordDenied();
    if (this.messageId && anchor && anchor !== this.messageId) throw new DiscordDenied();
    const exact =
      this.messageId ?? (this.access.reader && !this.access.preview ? anchor : undefined);
    if (exact) {
      const row = message.parse(
        await this.request(`/channels/${value}/messages/${id.parse(exact)}`),
      );
      if (row.id !== exact || row.channel_id !== value) throw new DiscordDenied();
      return query && !row.content.toLowerCase().includes(query.toLowerCase()) ? [] : [row];
    }
    const params = new URLSearchParams({ limit: String(query ? 100 : limit) });
    if (anchor) params.set("around", anchor);
    const rows = this.access.preview
      ? [exampleRoom, exampleThread].includes(value)
        ? [
            {
              id: "100000000000000993",
              channel_id: value,
              author: { username: "운영자" },
              content:
                "블로그 스터디 2기 활동을 마쳤습니다. 다음 3기는 진행 예정으로 확정했고 아직 모집을 시작하지 않았습니다.",
            },
          ]
        : value === examplePost.id
          ? [
              examplePost,
              ...["잘 읽었어요.", "다음 글도 기대할게요."].map((content, i) => ({
                id: String(100000000000000111n + BigInt(i)),
                channel_id: value,
                content,
                author: { username: "진우" },
              })),
            ]
          : [
              {
                id: "100000000000000101",
                channel_id: value,
                author: { username: "민지" },
                content: "키보드로 버튼에 포커스하면 테두리가 사라져요.",
                reactions: [{ emoji: { name: "👍" }, count: 3, me: false }],
              },
              {
                id: "100000000000000102",
                channel_id: value,
                author: { username: "진우" },
                content: "이번 주에는 포커스 표시를 수정하고 접근성 테스트를 추가하기로 했어요.",
              },
            ]
      : message.array().parse(await this.request(`/channels/${value}/messages?${params}`));
    if (anchor && !rows.some((m) => m.id === anchor && m.channel_id === value))
      throw new DiscordDenied();
    return rows
      .filter(
        (m) =>
          m.channel_id === value &&
          (!query || m.content.toLowerCase().includes(query.toLowerCase())),
      )
      .slice(0, limit);
  }
  async destination(value: string, reply?: string) {
    if (this.access.reader) throw new DiscordDenied();
    const room = await this.resolve(value);
    if ([15, 16].includes(room.type) || room.thread_metadata?.locked) throw new DiscordDenied();
    if (reply) {
      const exists = this.access.preview
        ? (await this.messages(value, 5)).some((m) => m.id === reply)
        : z
            .object({ id, channel_id: id })
            .safeParse(await this.request(`/channels/${value}/messages/${reply}`)).data;
      if (
        !exists ||
        (typeof exists !== "boolean" && (exists.id !== reply || exists.channel_id !== value))
      )
        throw new DiscordDenied();
    }
    return {
      channel: value,
      name: room.name,
      reply,
      archived: room.thread_metadata?.archived || undefined,
    };
  }
}
export interface DiscordTools {
  names: string[];
  catalog: string;
  call: (name: string, args: Record<string, unknown>) => Promise<string>;
}
export async function withDiscord<T>(
  access: Access,
  signal: AbortSignal,
  work: (tools: DiscordTools) => Promise<T>,
) {
  const discord = new Discord(access, signal);
  const server = new McpServer({ name: "dalestudy-discord", version: "1.0.0" });
  const client = new Client({ name: "dalestudy-agent", version: "1.0.0" });
  async function result(read: () => Promise<unknown>) {
    try {
      return { content: [{ type: "text" as const, text: JSON.stringify(await read()) }] };
    } catch (error) {
      signal.throwIfAborted();
      const text =
        error instanceof DiscordDenied
          ? error.message
          : error instanceof z.ZodError
            ? "Discord 응답 형식을 확인할 수 없어요."
            : "Discord에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.";
      return {
        isError: true,
        content: [{ type: "text" as const, text }],
        structuredContent: { reason: text },
      };
    }
  }
  const brief = ({ id, name, type, parent_id }: Channel) => ({ id, name, type, parent_id });
  server.registerTool(
    "list_channels",
    { description: "허용된 Discord 채널 목록", inputSchema: z.strictObject({}) },
    () => result(async () => (await discord.list()).map(brief)),
  );
  server.registerTool(
    "list_threads",
    {
      description: "공개 스레드와 포럼 글. 보관된 글은 channel과 archived=true로 조회",
      inputSchema: z.strictObject({ channel: id.optional(), archived: z.boolean().optional() }),
    },
    ({ channel, archived }) =>
      result(async () => (await discord.threads(channel, archived)).map(brief)),
  );
  server.registerTool(
    "list_posts",
    {
      description:
        "공개 채널의 활성·보관 스레드와 포럼 글, 원문 반응 및 작성자·봇 제외 댓글 수. from과 until은 한국 날짜 YYYY-MM-DD 양끝 포함, author는 작성자 ID 또는 이름",
      inputSchema: postQuery,
    },
    (input) => result(() => listPosts(discord, input)),
  );
  server.registerTool(
    "list_roles",
    { description: "DaleStudy 서버 역할 이름과 ID 조회", inputSchema: z.strictObject({}) },
    () => result(() => discord.roles()),
  );
  server.registerTool(
    "list_members",
    {
      description:
        "역할별 멤버 표시 이름과 ID 조회. role은 정확한 역할 이름 또는 ID, name은 선택 필터",
      inputSchema: memberQuery,
    },
    (input) => result(() => listMembers(discord, input)),
  );
  server.registerTool(
    "read_messages",
    {
      description:
        "채널 또는 스레드 메시지 조회. query는 최근 100개에서 검색, anchor는 기준 메시지 ID",
      inputSchema: z.strictObject({
        channel: id,
        anchor: id.optional(),
        query: z.string().trim().min(1).max(100).optional(),
        limit: z.number().int().min(1).max(30).optional(),
      }),
    },
    ({ channel, anchor, query, limit }) =>
      result(() => discord.messages(channel, limit ?? 15, anchor, query)),
  );
  server.registerTool(
    "draft_message",
    {
      description: "메시지 또는 답글 최종안 검토용. 전송하지 않음",
      inputSchema: z.strictObject({
        channel: id,
        reply: id.optional(),
        body: z.string().trim().min(1).max(2000),
      }),
    },
    ({ channel, reply, body }) =>
      result(async () => ({ destination: await discord.destination(channel, reply), body })),
  );
  server.registerTool(
    "draft_thread",
    {
      description:
        "공개 스레드 또는 포럼 글 생성 검토안. channel, title, body 필수. 특정 원문에서 시작할 때만 message ID 포함",
      inputSchema: threadInput,
    },
    (input) => result(() => threadDraft(discord, input)),
  );
  server.registerTool(
    "draft_reaction",
    {
      description: "지정한 원문에 유니코드 이모지 반응 한 개를 추가할 검토안. message는 메시지 ID",
      inputSchema: reactionInput,
    },
    (input) => result(() => reactionDraft(discord, input)),
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([client.connect(a), server.connect(b)]);
    const { tools } = await client.listTools();
    const allowed = tools.filter(
      (t) => !access.reader || ["list_channels", "list_threads", "read_messages"].includes(t.name),
    );
    const names = allowed.map((t) => t.name);
    return await work({
      names,
      catalog: JSON.stringify(
        allowed.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      ),
      async call(name, args) {
        signal.throwIfAborted();
        if (!names.includes(name)) throw new DiscordDenied();
        if (access.remote) {
          if (access.reader && name === "read_messages") {
            if (!access.beforeRead) throw new DiscordDenied();
            await access.beforeRead(id.parse(args.channel));
          }
          return access.remote(name, args);
        }
        const response = await client.callTool({ name, arguments: args });
        const block = response.content[0];
        if (response.isError || block?.type !== "text") {
          signal.throwIfAborted();
          const reason = z.object({ reason: z.string() }).safeParse(response.structuredContent)
            .data?.reason;
          throw new DiscordDenied(reason);
        }
        return block.text;
      },
    });
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
}

export async function postDiscord(issue: IssueProposal, token: string | Fetcher) {
  const destination = target.parse(issue.discord);
  if (!issue.body || issue.body.length > 2000 || !issue.revision) throw new DiscordDenied();
  const discord = new Discord({ token, preview: false }, AbortSignal.timeout(30000));
  if (destination.action)
    return executeAction(discord, destination, destination.action, issue.body);
  const room = await discord.destination(destination.channel, destination.reply);
  if (room.name !== destination.name || room.archived !== destination.archived)
    throw new DiscordDenied();
  const response = await discord.request(`/channels/${room.channel}/messages`, {
    content: issue.body,
    nonce: issue.revision.replaceAll("-", "").slice(0, 25),
    enforce_nonce: true,
    allowed_mentions: { parse: [], replied_user: false },
    flags: 4,
    message_reference: room.reply
      ? { message_id: room.reply, fail_if_not_exists: true }
      : undefined,
  });
  const sent = z.object({ id, channel_id: id }).parse(response);
  if (sent.channel_id !== room.channel) throw new Error();
  return sent.id;
}
