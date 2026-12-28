import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { discordGuild, type IssueProposal } from "../protocol";

const id = z.string().regex(/^\d{15,20}$/);
const channel = z.object({
  id,
  name: z.string(),
  type: z.number(),
  parent_id: id.nullish(),
  guild_id: id.optional(),
  thread_metadata: z.object({ archived: z.boolean(), locked: z.boolean().optional() }).optional(),
  permission_overwrites: z.array(z.object({ id, deny: z.string(), allow: z.string() })).optional(),
});
type Channel = z.infer<typeof channel>;
const channels = z
  .array(channel.optional().catch(undefined))
  .transform((rows) => rows.filter((room) => room !== undefined));
export const message = z.object({
  id,
  channel_id: id,
  author: z.object({ username: z.string() }),
  content: z.string(),
  timestamp: z.string().optional(),
});
export const target = z.object({
  channel: id,
  name: z.string(),
  reply: id.optional(),
  archived: z.boolean().optional(),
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
  { id: "1513687699729416232", name: "블로그-스터디", type: 0 },
];
export type Access = { preview: boolean; token?: string };
export class DiscordDenied extends Error {}
class Discord {
  private channels?: Channel[];
  constructor(
    private access: Access,
    private signal: AbortSignal,
  ) {}
  async request(path: string, body?: unknown) {
    if (this.access.preview || !this.access.token) throw new DiscordDenied();
    const response = await fetch(`https://discord.com/api/v10${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bot ${this.access.token.trim()}`,
        "Content-Type": "application/json",
        "User-Agent": "DiscordBot (https://github.com/DaleStudy/agent, 1.0)",
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(10000)]),
    });
    if (!response.ok) {
      if (response.status === 401)
        throw new DiscordDenied("Discord 봇 인증에 실패했어요. 운영 연결 설정을 확인해 주세요.");
      if (response.status === 403)
        throw new DiscordDenied("Discord 봇에 이 자료를 조회하거나 게시할 권한이 없어요.");
      if (response.status === 429)
        throw new DiscordDenied("Discord 요청 한도에 도달했어요. 잠시 후 다시 시도해 주세요.");
      if (response.status >= 400 && response.status < 500) throw new DiscordDenied();
      throw new Error("Discord 응답을 확인할 수 없어요.");
    }
    return response.json<unknown>();
  }
  async list() {
    if (this.channels) return this.channels;
    if (this.access.preview) return examples;
    const [data, roles] = await Promise.all([
      this.request(`/guilds/${discordGuild}/channels`),
      this.request(`/guilds/${discordGuild}/roles`),
    ]);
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
  async threads(parent?: string, archived = false) {
    const parents = (await this.list()).filter((p) => !parent || p.id === parent);
    if (parent && !parents.length) throw new DiscordDenied();
    if (archived && !parent) throw new DiscordDenied();
    if (this.access.preview)
      return !archived && (!parent || parent === sample)
        ? [{ id: thread, type: 11, name: "버튼 접근성", parent_id: sample }]
        : [];
    const { threads } = z
      .object({ threads: channels })
      .parse(
        await this.request(
          archived
            ? `/channels/${parent}/threads/archived/public?limit=100`
            : `/guilds/${discordGuild}/threads/active`,
        ),
      );
    return threads.filter((t) => publicThread(t, parents));
  }
  async resolve(value: string): Promise<Channel> {
    const rooms = await this.list();
    const root = rooms.find((c) => c.id === value);
    if (root) return root;
    if (this.access.preview && value === thread) return (await this.threads())[0];
    const found = channel.safeParse(await this.request(`/channels/${value}`)).data;
    if (!found || found.id !== value || !publicThread(found, rooms)) throw new DiscordDenied();
    return found;
  }
  async messages(value: string, limit: number, anchor?: string, query?: string) {
    const room = await this.resolve(value);
    if ([15, 16].includes(room.type)) throw new DiscordDenied();
    const params = new URLSearchParams({ limit: String(query ? 100 : limit) });
    if (anchor) params.set("around", anchor);
    const rows = this.access.preview
      ? [
          {
            id: "100000000000000101",
            channel_id: value,
            author: { username: "민지" },
            content: "키보드로 버튼에 포커스하면 테두리가 사라져요.",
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
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([client.connect(a), server.connect(b)]);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    return await work({
      names,
      catalog: JSON.stringify(
        tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      ),
      async call(name, args) {
        signal.throwIfAborted();
        if (!names.includes(name)) throw new DiscordDenied();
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

export async function postDiscord(issue: IssueProposal, token: string) {
  const destination = target.parse(issue.discord);
  if (!issue.body || issue.body.length > 2000 || !issue.revision) throw new DiscordDenied();
  const discord = new Discord({ token, preview: false }, AbortSignal.timeout(30000));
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
