import type { Access } from "./discord";
import { DiscordDenied } from "./discord-data";
import { callback, previewOrigin } from "./discord-link";

export type Login = { origin: string; cookie: string };
export function loginFor(request: Request): Login {
  return {
    origin: new URL(request.url).origin,
    cookie:
      request.headers
        .get("cookie")
        ?.split(/;\s*/)
        .find((value) => value.startsWith("__Host-session=")) ?? "",
  };
}

export async function previewCallback(request: Request, db: D1Database) {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin + url.pathname !== callback) return;
  const state = url.searchParams.get("state") ?? "";
  const pr = /^([1-9]\d{0,9})-[\w-]{43}$/.exec(state)?.[1];
  if (!pr) return;
  const pending = await db
    .prepare(
      "SELECT 1 FROM discord_states WHERE owner LIKE ? AND state=? AND binding<>'' AND expires>?",
    )
    .bind(`pr-${pr}:%`, state, Date.now())
    .first();
  if (!pending) return new Response(null, { status: 400 });
  const destination = new URL(url.pathname, previewOrigin(pr));
  destination.searchParams.set("state", state);
  const code = url.searchParams.get("code");
  if (code && !url.searchParams.has("error")) destination.searchParams.set("code", code);
  else destination.searchParams.set("error", "cancelled");
  return new Response(null, {
    status: 303,
    headers: {
      Location: destination.href,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export async function previewAccount(service: Fetcher, login: Login) {
  const response = await service.fetch(new URL("/account", login.origin), {
    headers: { Cookie: login.cookie },
    redirect: "manual",
  });
  if (!response.ok) throw new DiscordDenied();
  return response.json<{
    canResearch: boolean;
    canLink: boolean;
    account: { member: string; version: string } | null;
  }>();
}

export function previewRead(
  service: Fetcher,
  login: Login,
  signal: AbortSignal,
  scope?: { owner: string; version: string; channels: string[] },
) {
  async function send(tool?: { name: string; args: Record<string, unknown> }) {
    const response = await service.fetch(new URL("/read", login.origin), {
      method: "POST",
      headers: { Cookie: login.cookie, "Content-Type": "application/json" },
      redirect: "manual",
      signal,
      body: JSON.stringify({ tool, scope }),
    });
    if (!response.ok) throw new DiscordDenied();
    return response.text();
  }
  const access: Access = {
    preview: false,
    reader: scope?.owner,
    remote: (name, args) => send({ name, args }),
  };
  return { access, check: () => send() };
}
