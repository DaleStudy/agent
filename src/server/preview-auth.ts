import { type AuthEnv, authenticate, authRoute } from "./auth";
import { publicRead } from "./public-read";

const callbackUrl = "https://dalestudy-agent-login.dalestudy.workers.dev/auth/callback";

export function relay(request: Request) {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin + url.pathname !== callbackUrl)
    return new Response(null, { status: 404 });
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code");
  const pr = /^([1-9]\d{0,9})-[\w-]{43}$/.exec(state)?.[1];
  if (!code || !pr) return new Response(null, { status: 400 });
  const destination = new URL(
    `https://dalestudy-agent-pr-${pr}.dalestudy.workers.dev/auth/callback`,
  );
  destination.search = new URLSearchParams({ state, code }).toString();
  return new Response(null, {
    status: 303,
    headers: {
      Location: destination.href,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export async function previewAuth(request: Request, env: AuthEnv) {
  const { origin, pathname } = new URL(request.url);
  const pr = /^https:\/\/dalestudy-agent-pr-([1-9]\d{0,9})\.dalestudy\.workers\.dev$/.exec(
    origin,
  )?.[1];
  if (!pr) return new Response(null, { status: 403 });
  if (pathname === "/public-read") return publicRead(request, env);
  if (pathname === "/identity") {
    const params = new URL(request.url).searchParams;
    const user = await authenticate(request, env, params.has("role"), params.has("catalog"));
    return Response.json(user, {
      status: user ? 200 : 401,
      headers: { "Cache-Control": "no-store" },
    });
  }
  return authRoute(request, env, { callbackUrl, statePrefix: `${pr}-` });
}
