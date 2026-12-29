import { z } from "zod";
import { discordGuild } from "../protocol";
import { Discord } from "./discord";
import { id } from "./discord-data";
import { member } from "./discord-permissions";

export type DiscordEnv = {
  DB: D1Database;
  PREVIEW?: string;
  DISCORD?: Fetcher | string;
  DISCORD_READ?: Fetcher;
  DISCORD_CLIENT_ID?: string;
  DISCORD_RESEARCH_CHANNEL?: string;
};
export const previewOrigin = (pr: string) =>
  `https://dalestudy-agent-pr-${pr}.dalestudy.workers.dev`;
export const callback = "https://agent.dalestudy.com/api/discord/callback";
export const canLink = (env: DiscordEnv) =>
  env.PREVIEW === "true" || (!!env.DISCORD && id.safeParse(env.DISCORD_CLIENT_ID).success);
export const enabled = (env: DiscordEnv) =>
  env.PREVIEW === "true" ||
  (canLink(env) &&
    (env.DISCORD_RESEARCH_CHANNEL === "all" ||
      /^\d{15,20}(?:\/\d{15,20})?$/.test(env.DISCORD_RESEARCH_CHANNEL ?? "")));
export function linked(db: D1Database, owner: string) {
  return db
    .prepare("SELECT member,version FROM discord_links WHERE owner=?")
    .bind(owner)
    .first<{ member: string; version: string }>();
}
function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
async function digest(text: string) {
  return encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
  );
}
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const redirect = (result: string) =>
  new Response(null, {
    status: 303,
    headers: {
      Location: `/?discord=${result}`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });

async function identify(code: string, client: string, verifier: string, token: string | Fetcher) {
  const options = {
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  } as const;
  const response = await fetch("https://discord.com/api/v10/oauth2/token", {
    ...options,
    method: "POST",
    body: new URLSearchParams({
      client_id: client,
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: callback,
    }),
  });
  if (!response.ok) throw new Error();
  const info = z
    .object({
      access_token: z.string().min(1),
      scope: z.literal("identify"),
      token_type: z.literal("Bearer"),
    })
    .parse(await response.json());
  const profile = await fetch("https://discord.com/api/v10/users/@me", {
    ...options,
    headers: { Authorization: `Bearer ${info.access_token}` },
  });
  if (!profile.ok) throw new Error();
  const user = z.object({ id }).parse(await profile.json());
  const discord = new Discord({ preview: false, token }, options.signal);
  const current = member.parse(await discord.request(`/guilds/${discordGuild}/members/${user.id}`));
  if (current.user.id !== user.id) throw new Error();
  return user.id;
}
export async function discordLinkRoute(
  request: Request,
  env: DiscordEnv,
  owner: string,
  pr?: string,
) {
  const { pathname, origin, searchParams } = new URL(request.url);
  const db = env.DB;
  const post = request.method === "POST";
  const returning = request.method === "GET" && pathname === "/api/discord/callback";
  const fail = () =>
    returning ? redirect("failed") : json({ error: "Discord 연결 상태를 확인해 주세요." }, 409);
  try {
    if (post && pathname === "/api/discord/unlink") {
      await db.batch([
        db.prepare("DELETE FROM discord_states WHERE owner=?").bind(owner),
        db.prepare("DELETE FROM discord_links WHERE owner=?").bind(owner),
      ]);
      return json({});
    }
    const start = post && pathname === "/api/discord/link";
    if (!canLink(env) || (!start && !returning) || (await linked(db, owner))) return fail();
    if (env.PREVIEW === "true") {
      if (!start) return fail();
      const { account } = z
        .strictObject({ account: z.enum(["allowed", "limited"]) })
        .parse(await request.json());
      await db
        .prepare("INSERT INTO discord_links(owner,member,version) VALUES (?,?,?)")
        .bind(owner, `${account}:${owner}`, crypto.randomUUID())
        .run();
      return json({});
    }
    const cookie = request.headers
      .get("cookie")
      ?.split(/;\s*/)
      .find((s) => s.startsWith("__Host-session="));
    if (
      (pr ? origin !== previewOrigin(pr) : `${origin}/api/discord/callback` !== callback) ||
      !cookie ||
      !env.DISCORD_CLIENT_ID ||
      !env.DISCORD
    )
      return fail();
    const binding = await digest(cookie);
    if (start) {
      const state = (pr ? `${pr}-` : "") + random(),
        verifier = random();
      await db
        .prepare(
          "INSERT OR REPLACE INTO discord_states(owner,state,binding,verifier,expires) VALUES (?,?,?,?,?)",
        )
        .bind(owner, state, binding, verifier, Date.now() + 300000)
        .run();
      const params = new URLSearchParams({
        response_type: "code",
        client_id: env.DISCORD_CLIENT_ID,
        redirect_uri: callback,
        scope: "identify",
        state,
        code_challenge: await digest(verifier),
        code_challenge_method: "S256",
        prompt: "consent",
      });
      return json({ url: `https://discord.com/oauth2/authorize?${params}` });
    }
    const state = searchParams.get("state") ?? "";
    const pending = await db
      .prepare(
        "UPDATE discord_states SET binding='' WHERE owner=? AND state=? AND binding=? AND expires>? RETURNING verifier",
      )
      .bind(owner, state, binding, Date.now())
      .first<{ verifier: string }>();
    if (!pending) return fail();
    try {
      const code = searchParams.get("code");
      if (!code || searchParams.has("error")) return redirect("cancelled");
      const account = await identify(code, env.DISCORD_CLIENT_ID, pending.verifier, env.DISCORD);
      const result = await db
        .prepare(
          "INSERT OR IGNORE INTO discord_links(owner,member,version) SELECT owner,?,? FROM discord_states WHERE owner=? AND state=? AND expires>? RETURNING owner",
        )
        .bind(pr ? `pr-${pr}:${account}` : account, crypto.randomUUID(), owner, state, Date.now())
        .first();
      return result ? redirect("linked") : fail();
    } finally {
      await db
        .prepare("DELETE FROM discord_states WHERE owner=? AND state=?")
        .bind(owner, state)
        .run();
    }
  } catch {
    return fail();
  }
}
