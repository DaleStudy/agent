import { z } from "zod";
import { discordGuild } from "../protocol";
import { type Channel, DiscordDenied, id } from "./discord-data";

const bits = z.string().regex(/^\d+$/).transform(BigInt);
const guild = z.object({
  id: z.literal(discordGuild),
  owner_id: id,
  roles: z.array(z.object({ id, permissions: bits })),
});
export const member = z.object({
  user: z.object({ id }),
  roles: z.array(id),
  pending: z.literal(false).optional(),
});
const overrides = z.array(
  z.object({ id, type: z.union([z.literal(0), z.literal(1)]), allow: bits, deny: bits }),
);
const read = (1n << 10n) | (1n << 16n);
export function readers(server: unknown, accounts: { id: string; data: unknown }[]) {
  const { roles, owner_id } = guild.parse(server);
  const permissions = new Map(roles.map((r) => [r.id, r.permissions]));
  if (!accounts.length || permissions.size !== roles.length) throw new DiscordDenied();
  const people = accounts.map((account) => {
    const m = member.parse(account.data);
    if (m.user.id !== account.id) throw new DiscordDenied();
    const roles = new Set(m.roles);
    let base = 0n;
    for (const role of [discordGuild, ...roles]) {
      const value = permissions.get(role);
      if (value === undefined) throw new DiscordDenied();
      base |= value;
    }
    return { user: m.user.id, roles, base };
  });
  return (room: Channel) => {
    if (room.guild_id !== discordGuild || ![0, 5, 15, 16].includes(room.type)) return false;
    const rules = overrides.safeParse(room.permission_overwrites).data;
    if (!rules || new Set(rules.map((o) => o.id)).size !== rules.length) return false;
    return people.every(({ user, roles, base }) => {
      if (user === owner_id || (base & 8n) !== 0n) return true;
      const everyone = rules.find((o) => o.type === 0 && o.id === discordGuild);
      let effective = everyone ? (base & ~everyone.deny) | everyone.allow : base;
      let allow = 0n,
        deny = 0n;
      for (const rule of rules) {
        if (rule.type === 0 && rule.id !== discordGuild && roles.has(rule.id)) {
          allow |= rule.allow;
          deny |= rule.deny;
        }
      }
      effective = (effective & ~deny) | allow;
      const personal = rules.find((o) => o.type === 1 && o.id === user);
      if (personal) effective = (effective & ~personal.deny) | personal.allow;
      return (effective & read) === read;
    });
  };
}
