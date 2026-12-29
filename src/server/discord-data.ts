import { z } from "zod";
export class DiscordDenied extends Error {}
export class DiscordMissing extends DiscordDenied {}
export const examplePost = {
  id: "100000000000000012",
  channel_id: "100000000000000012",
  author: { id: "100000000000000901", username: "민지" },
  content: "첫 글을 공유합니다. 이번 주에 쓴 글을 소개해 주세요.",
  reactions: [{ emoji: { name: "👍" }, count: 3, me: false }],
};
export const id = z.string().regex(/^\d{15,20}$/);
export const channel = z.object({
  id,
  name: z.string(),
  type: z.number(),
  parent_id: id.nullish(),
  guild_id: id.optional(),
  owner_id: id.optional(),
  thread_metadata: z
    .object({
      archived: z.boolean(),
      locked: z.boolean().optional(),
      create_timestamp: z.string().nullish(),
      archive_timestamp: z.string().optional(),
    })
    .optional(),
  permission_overwrites: z
    .array(z.object({ id, type: z.number().optional(), deny: z.string(), allow: z.string() }))
    .optional(),
});
export type Channel = z.infer<typeof channel>;
export const channels = z
  .array(channel.optional().catch(undefined))
  .transform((rows) => rows.filter((room) => room !== undefined));
