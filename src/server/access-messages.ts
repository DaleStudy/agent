import { z } from "zod";
import type { BatchRow, BatchStep } from "../protocol";
import type { Discord } from "./discord";
import { DiscordDenied, id } from "./discord-data";
import { Rejected } from "./github-user";

const source = z.object({
  id,
  channel_id: id,
  author: z.object({ id }),
  edited_timestamp: z.string().nullish(),
  reactions: z
    .array(
      z.object({
        me: z.boolean(),
        emoji: z.object({ name: z.string().nullable(), id: id.nullish() }),
      }),
    )
    .optional(),
});
const reply = z.object({
  id,
  channel_id: id,
  author: z.object({ id }),
  content: z.string(),
  message_reference: z.object({ message_id: id.optional() }).nullish(),
});
export async function inspectMessage(discord: Discord, row: BatchRow) {
  const { channel, message } = row;
  if (discord.access.preview) return { original: message };
  const room = await discord.destination(channel, message);
  const target = source.parse(await discord.request(`/channels/${channel}/messages/${message}`));
  if (target.id !== message || target.channel_id !== channel) throw new Error();
  const original = JSON.stringify([
    room.name,
    target.author.id,
    target.edited_timestamp,
    room.archived,
  ]);
  const emoji = row.steps.find((s) => s.kind === "reaction")?.value;
  const reacted =
    emoji &&
    target.reactions?.some(
      (r) =>
        r.me &&
        !r.emoji.id &&
        r.emoji.name?.replaceAll("\uFE0F", "") === emoji.replaceAll("\uFE0F", ""),
    );
  const text = row.steps.find((s) => s.kind === "reply")?.value;
  if (!text) return { original, reacted: !!reacted };
  const bot = z.object({ id, bot: z.literal(true) }).parse(await discord.request("/users/@me"));
  const recent = reply
    .array()
    .parse(await discord.request(`/channels/${channel}/messages?limit=100`));
  const match = recent.find(
    (r) =>
      r.channel_id === channel &&
      r.author.id === bot.id &&
      r.content === text &&
      r.message_reference?.message_id === message,
  );
  return { original, reacted: !!reacted, reply: match?.id };
}
export async function sendMessage(discord: Discord, row: BatchRow, step: BatchStep) {
  if (!step.value || !step.nonce || !row.original) throw new Rejected();
  if (discord.access.preview) return {};
  const { channel, message } = row;
  try {
    if (step.kind === "reaction") {
      await discord.request(
        `/channels/${channel}/messages/${message}/reactions/${encodeURIComponent(step.value)}/@me`,
        undefined,
        "PUT",
      );
      return { sent: message };
    }
    const sent = z.object({ id, channel_id: id }).parse(
      await discord.request(`/channels/${channel}/messages`, {
        content: step.value,
        nonce: step.nonce,
        enforce_nonce: true,
        flags: 4,
        allowed_mentions: { parse: [], replied_user: false },
        message_reference: { message_id: message, fail_if_not_exists: true },
      }),
    );
    if (sent.channel_id !== channel) throw new Error();
    return { sent: sent.id };
  } catch (error) {
    if (error instanceof DiscordDenied) throw new Rejected();
    throw error;
  }
}
