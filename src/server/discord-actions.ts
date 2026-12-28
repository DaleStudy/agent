import { z } from "zod";
import { type DiscordTarget, discordGuild } from "../protocol";
import type { Discord } from "./discord";
import { DiscordDenied, id } from "./discord-data";

const title = z.string().trim().min(1).max(100);
const emoji = z
  .string()
  .max(48)
  .refine(
    (value) =>
      /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)/u.test(
        value,
      ) &&
      !/[\s/]/.test(value) &&
      Array.from(new Intl.Segmenter().segment(value)).length === 1,
  );
const original = z.object({ id, content: z.string(), edited: z.string().nullish() });
export const action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reaction"), emoji, original }),
  z.object({ kind: z.literal("thread"), title, type: z.number(), original: original.optional() }),
]);
export const reactionInput = z.strictObject({ channel: id, message: id, emoji });
export const threadInput = z.strictObject({
  channel: id,
  message: id.optional(),
  title,
  body: z.string().trim().min(1).max(2000),
});
const source = z.object({
  id,
  channel_id: id,
  content: z.string(),
  edited_timestamp: z.string().nullish(),
  flags: z.number().optional(),
  thread: z.object({ id }).optional(),
  reactions: z
    .array(
      z.object({
        emoji: z.object({ name: z.string().nullable(), id: id.nullish() }),
        me: z.boolean(),
      }),
    )
    .optional(),
});
async function readOriginal(discord: Discord, room: string, message: string, reaction?: string) {
  const value = discord.access.preview
    ? (await discord.messages(room, 5)).find((row) => row.id === message)
    : await discord.request(`/channels/${room}/messages/${message}`);
  const row = source.safeParse(value).data;
  if (!row || row.id !== message || row.channel_id !== room) throw new DiscordDenied();
  if (reaction) {
    const normalize = (s: string) => s.replaceAll("\uFE0F", "");
    if (
      row.reactions?.some(
        (r) => r.me && !r.emoji.id && normalize(r.emoji.name ?? "") === normalize(reaction),
      )
    )
      throw new DiscordDenied("봇이 이 메시지에 이미 같은 반응을 남겼어요.");
  } else if (row.thread || (row.flags ?? 0) & 32)
    throw new DiscordDenied("이미 스레드가 열린 메시지예요.");
  return { id: message, content: row.content, edited: row.edited_timestamp };
}

export async function reactionDraft(discord: Discord, input: z.infer<typeof reactionInput>) {
  const room = await discord.resolve(input.channel);
  if (
    [15, 16].includes(room.type) ||
    room.thread_metadata?.locked ||
    room.thread_metadata?.archived
  )
    throw new DiscordDenied("현재 반응을 추가할 수 없는 채널이에요.");
  const original = await readOriginal(discord, room.id, input.message, input.emoji);
  return {
    destination: {
      channel: room.id,
      name: room.name,
      action: { kind: "reaction" as const, original, emoji: input.emoji },
    },
    body: input.emoji,
  };
}
export async function threadDraft(discord: Discord, input: z.infer<typeof threadInput>) {
  const room = await discord.resolve(input.channel);
  if (!(input.message ? [0, 5] : [0, 15, 16]).includes(room.type))
    throw new DiscordDenied("공개 텍스트 채널이나 포럼을 선택해 주세요.");
  const original = input.message ? await readOriginal(discord, room.id, input.message) : undefined;
  const scan = await discord.scanThreads(room.id);
  const normalize = (s: string) => s.normalize("NFC").trim().toLowerCase();
  if (
    scan.items.some((t) => normalize(t.name) === normalize(input.title) || t.id === input.message)
  )
    throw new DiscordDenied("이미 같은 스레드가 있어요. 원문과 제목을 확인해 주세요.");
  if (scan.partial)
    throw new DiscordDenied("보관 스레드를 모두 확인할 수 없어 중복 생성을 중단했어요.");
  return {
    destination: {
      channel: room.id,
      name: room.name,
      action: { kind: "thread" as const, type: room.type, title: input.title, original },
    },
    body: input.body,
  };
}

export class ThreadCreated extends Error {
  constructor(readonly id: string) {
    super("스레드는 생성됐어요. 첫 메시지 게시 여부를 링크에서 확인해 주세요.");
  }
}
export async function executeAction(
  discord: Discord,
  room: DiscordTarget,
  change: z.infer<typeof action>,
  body: string,
) {
  const channel = room.channel;
  const message = change.original?.id;
  const current =
    change.kind === "reaction"
      ? await reactionDraft(discord, { channel, message: change.original.id, emoji: change.emoji })
      : await threadDraft(discord, { channel, message, title: change.title, body });
  const inspected = current.destination.action;
  if (
    current.destination.name !== room.name ||
    current.body !== body ||
    inspected.original?.content !== change.original?.content ||
    inspected.original?.edited !== change.original?.edited ||
    (change.kind === "thread" && (inspected.kind !== "thread" || inspected.type !== change.type))
  )
    throw new DiscordDenied("검토한 채널이나 원문이 변경됐어요. 다시 요청해 주세요.");
  if (change.kind === "reaction") {
    await discord.request(
      `/channels/${channel}/messages/${message}/reactions/${encodeURIComponent(change.emoji)}/@me`,
      undefined,
      "PUT",
    );
    return change.original.id;
  }
  const forum = [15, 16].includes(change.type);
  const post = { content: body, allowed_mentions: { parse: [], replied_user: false }, flags: 4 };
  const path = message
    ? `/channels/${channel}/messages/${message}/threads`
    : `/channels/${channel}/threads`;
  const created = z.object({ id, parent_id: id, type: z.number(), guild_id: id.optional() }).parse(
    await discord.request(path, {
      name: change.title,
      ...(forum ? { message: post } : message ? {} : { type: 11 }),
    }),
  );
  if (
    created.parent_id !== channel ||
    ![10, 11].includes(created.type) ||
    (created.guild_id && created.guild_id !== discordGuild) ||
    (message && created.id !== message)
  )
    throw new Error();
  if (!forum) {
    try {
      const sent = z
        .object({ id, channel_id: id })
        .parse(await discord.request(`/channels/${created.id}/messages`, post));
      if (sent.channel_id !== created.id) throw new Error();
    } catch {
      throw new ThreadCreated(created.id);
    }
  }
  return created.id;
}
