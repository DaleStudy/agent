import { z } from "zod";
import { discordGuild } from "../protocol";
import { type Access, botFetch, Discord, withDiscord } from "./discord";
import { id } from "./discord-data";
import { canLink, discordLinkRoute, enabled, linked } from "./discord-link";

export interface BotEnv {
  DB: D1Database;
  LOGIN: Fetcher;
  DISCORD_TOKEN: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_RESEARCH_CHANNEL?: string;
}
const denied = () => new Response(null, { status: 403 });
const guild = new RegExp(
  `^/guilds/${discordGuild}(?:/roles|/channels|/members(?:/\\d+)?|/threads/active)?$`,
);
const room = /^\/channels\/\d+(?:\/messages(?:\/\d+)?|\/threads\/archived\/public)?$/;
const role = new RegExp(`^/guilds/${discordGuild}/members/\\d+/roles/\\d+$`);

export async function productionDiscord(request: Request, token: string) {
  const url = new URL(request.url);
  if (!token || url.origin !== "https://discord.com" || !url.pathname.startsWith("/api/v10/"))
    return denied();
  const path = url.pathname.slice("/api/v10".length);
  const { method } = request;
  const allowed =
    (method === "GET" && (path === "/users/@me" || guild.test(path) || room.test(path))) ||
    (method === "PUT" &&
      (role.test(path) || /^\/channels\/\d+\/messages\/\d+\/reactions\/[^/]+\/@me$/.test(path))) ||
    (method === "POST" && /^\/channels\/\d+\/(messages|(?:messages\/\d+\/)?threads)$/.test(path));
  if (!allowed) return denied();
  return botFetch(token, url.href, { method, body: request.body, signal: request.signal });
}

const tool = z.strictObject({
  name: z.enum([
    "list_channels",
    "list_threads",
    "read_messages",
    "list_posts",
    "list_roles",
    "list_members",
    "draft_message",
    "draft_thread",
    "draft_reaction",
  ]),
  args: z.record(z.string(), z.unknown()),
});
const read = z.strictObject({
  tool: tool.optional(),
  scope: z
    .strictObject({
      owner: z.string().regex(/^\d+$/),
      version: z.uuid(),
      channels: z.array(id).max(500),
    })
    .optional(),
});

export async function previewDiscord(request: Request, env: BotEnv) {
  const { origin, pathname } = new URL(request.url);
  const pr = /^https:\/\/dalestudy-agent-pr-([1-9]\d{0,9})\.dalestudy\.workers\.dev$/.exec(
    origin,
  )?.[1];
  const cookie = request.headers.get("cookie");
  if (!pr || !cookie) return denied();
  try {
    const input =
      pathname === "/read" && request.method === "POST"
        ? read.parse(await request.json())
        : undefined;
    const scope = input?.scope;
    const auth = await env.LOGIN.fetch(new URL(scope ? "/identity?role=1" : "/identity", origin), {
      headers: { Cookie: cookie },
      redirect: "manual",
      signal: request.signal,
    });
    if (!auth.ok) return denied();
    const user = z
      .object({ id: z.string().regex(/^\d+$/), admin: z.boolean().optional() })
      .parse(await auth.json());
    const prefix = `pr-${pr}:`;
    const owner = prefix + user.id;
    const config = { ...env, DISCORD: env.DISCORD_TOKEN };
    if (pathname.startsWith("/api/discord/")) return discordLinkRoute(request, config, owner, pr);
    const account = () => linked(env.DB, owner);
    if (pathname === "/account" && request.method === "GET") {
      const link = await account();
      return Response.json(
        {
          canLink: canLink(config),
          canResearch: enabled(config),
          account: link && {
            member: id.parse(link.member.slice(prefix.length)),
            version: link.version,
          },
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!env.DISCORD_TOKEN || !input || (!scope && !input.tool)) return denied();
    const access: Access = { preview: false, token: env.DISCORD_TOKEN };
    let verify: (() => Promise<boolean>) | undefined;
    if (scope) {
      if (!enabled(config) || (scope.owner !== user.id && (!user.admin || input.tool)))
        return denied();
      const link = await account();
      if (!link?.member.startsWith(prefix)) return denied();
      verify = async () =>
        (await account())?.version === link.version &&
        (scope.owner === user.id
          ? link.version
          : (await linked(env.DB, prefix + scope.owner))?.version) === scope.version;
      if (!(await verify())) return denied();
      access.reader = id.parse(link.member.slice(prefix.length));
      access.channel = env.DISCORD_RESEARCH_CHANNEL;
      access.beforeRead = async (room) => {
        if (!scope.channels.includes(room)) throw new Error();
      };
      const discord = new Discord(access, request.signal);
      await discord.list();
      for (const channel of scope.channels) await discord.resolve(channel);
    }
    const action = input.tool;
    const result = action
      ? await withDiscord(access, request.signal, (tools) => tools.call(action.name, action.args))
      : "";
    if (verify && !(await verify())) return denied();
    return new Response(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return denied();
  }
}
