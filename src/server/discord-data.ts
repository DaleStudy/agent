import { z } from "zod";
export class DiscordDenied extends Error {}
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
  permission_overwrites: z.array(z.object({ id, deny: z.string(), allow: z.string() })).optional(),
});
export type Channel = z.infer<typeof channel>;
export const channels = z
  .array(channel.optional().catch(undefined))
  .transform((rows) => rows.filter((room) => room !== undefined));
