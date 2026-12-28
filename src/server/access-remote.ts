import { z } from "zod";
import { type AccessSnapshot, discordGuild } from "../protocol";
import { inspectMessage, sendMessage } from "./access-messages";
import type { BatchRemote } from "./access-review";
import type { Discord } from "./discord";
import { DiscordDenied, id } from "./discord-data";
import { applicant, qualifies, team } from "./github-eligibility";
import { Rejected, type Send } from "./github-user";

const teamPath = `orgs/DaleStudy/teams/${team}`;
const roleId = "1560966412778872902";
const guild = `/guilds/${discordGuild}`;
const member = z.object({
  user: z.object({ id, bot: z.boolean().optional() }),
  roles: z.array(id),
});
const role = z.object({
  id,
  name: z.string(),
  permissions: z.string().regex(/^\d+$/),
  managed: z.boolean(),
  position: z.number(),
});
const manageRoles = 1n << 28n,
  administrator = 8n;
async function inspectDiscord(discord: Discord, subject: string, checkWrite: boolean) {
  const [roles, person] = await Promise.all([
    discord.request(`${guild}/roles`),
    discord.request(`${guild}/members/${subject}`),
  ]);
  const all = role.array().parse(roles);
  const allowed = all.find((r) => r.id === roleId);
  const target = member.parse(person);
  if (
    !allowed ||
    allowed.managed ||
    target.user.bot ||
    target.user.id !== subject ||
    (BigInt(allowed.permissions) & (manageRoles | administrator)) !== 0n
  )
    throw new Error();
  const hasRole = target.roles.includes(roleId);
  if (checkWrite && !hasRole) {
    const bot = z.object({ id, bot: z.literal(true) }).parse(await discord.request("/users/@me"));
    const self = member.parse(await discord.request(`${guild}/members/${bot.id}`));
    const own = all.filter((r) => r.id === discordGuild || self.roles.includes(r.id));
    const permissions = own.reduce((bits, r) => bits | BigInt(r.permissions), 0n);
    if (
      self.user.id !== bot.id ||
      !(permissions & (manageRoles | administrator)) ||
      !own.some((r) => r.position > allowed.position)
    )
      throw new Error();
  }
  return { hasRole, roleName: allowed.name };
}
export async function inspectAccount(
  send: Send,
  discord: Discord,
  thread: string,
  checkRole: boolean,
): Promise<AccessSnapshot> {
  const source = await applicant(discord, thread);
  if (!source) throw new Error();
  const { login, discordId } = source;
  async function get(path: string) {
    const res = await send(path);
    if (!res.ok) throw new Error();
    return res.json<unknown>();
  }
  z.object({ state: z.literal("active"), role: z.literal("admin") }).parse(
    await get("user/memberships/orgs/DaleStudy"),
  );
  const info = z
    .object({
      slug: z.literal(team),
      id: z.number().int().positive(),
      created_at: z.iso.datetime({ offset: true }),
    })
    .parse(await get(teamPath));
  const user = z
    .object({ login: z.string(), type: z.literal("User"), id: z.number().int().positive() })
    .parse(await get(`users/${login}`));
  if (user.login.toLowerCase() !== login) throw new Error();
  const membership = await send(`${teamPath}/memberships/${login}`);
  if (!membership.ok && membership.status !== 404) throw new Error();
  const state = membership.ok
    ? z.object({ state: z.enum(["active", "pending"]) }).parse(await membership.json()).state
    : "none";
  const eligible = await qualifies(send, login, Date.parse(info.created_at));
  if (eligible === undefined) throw new Error();
  const roles = await inspectDiscord(discord, discordId, checkRole && eligible);
  return {
    ...source,
    githubId: user.id,
    teamId: info.id,
    team,
    roleId,
    member: state,
    eligible,
    ...roles,
  };
}

export function fixture(channel: string): AccessSnapshot {
  const index = [
    "100000000000000019",
    "100000000000000020",
    "100000000000000021",
    "100000000000000022",
  ].indexOf(channel);
  if (index < 0) throw new Error();
  return {
    login: ["example-one", "example-two", "example-three", "example-four"][index],
    githubId: index + 1,
    teamId: 1,
    team,
    roleId,
    discordId: `10000000000000090${index}`,
    member: index === 1 ? "active" : index === 3 ? "pending" : "none",
    hasRole: index === 3,
    roleName: team,
    eligible: index !== 2,
  };
}

export function accessRemote(preview: boolean, send: Send, discord: () => Discord): BatchRemote {
  return {
    async inspect(row, step) {
      const messages = row.original ? await inspectMessage(discord(), row) : {};
      if (!row.account) return messages;
      if (preview) {
        const account = fixture(row.channel);
        if (row.steps.some((s) => s.kind === "invite" && s.state === "done"))
          account.member = "pending";
        if (row.steps.some((s) => s.kind === "role" && s.state === "done")) account.hasRole = true;
        return { ...messages, account };
      }
      return {
        ...messages,
        account: await inspectAccount(send, discord(), row.channel, step.kind === "role"),
      };
    },
    async apply(row, step) {
      if (step.kind === "reply" || step.kind === "reaction")
        return sendMessage(discord(), row, step);
      const a = row.account;
      if (!a?.eligible || a.roleId !== roleId || a.team !== team) throw new Rejected();
      if (step.kind === "invite" && a.member === "none") {
        if (preview) return { member: "pending" };
        const response = await send(
          `${teamPath}/memberships/${a.login}`,
          { role: "member" },
          "PUT",
        );
        if (response.status >= 400 && response.status < 500) throw new Rejected();
        if (!response.ok) throw new Error();
        return {
          member: z.object({ state: z.enum(["pending", "active"]) }).parse(await response.json())
            .state,
        };
      }
      if (step.kind === "role" && !a.hasRole) {
        if (!preview) {
          try {
            await discord().request(
              `${guild}/members/${a.discordId}/roles/${roleId}`,
              undefined,
              "PUT",
            );
          } catch (error) {
            if (error instanceof DiscordDenied) throw new Rejected();
            throw error;
          }
        }
        return {};
      }
      throw new Rejected();
    },
  };
}
