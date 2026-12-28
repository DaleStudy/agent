import { afterEach, expect, it, vi } from "vitest";
import { previewAuth, relay } from "../src/server/preview-auth";

const host = "https://dalestudy-agent-pr-28.dalestudy.workers.dev";
const callback = "https://dalestudy-agent-login.dalestudy.workers.dev/auth/callback";
const env = {
  GITHUB_CLIENT_ID: "client",
  GITHUB_CLIENT_SECRET: "test-secret",
  SESSION_SECRET: btoa("x".repeat(32)),
};
afterEach(() => vi.unstubAllGlobals());

it("routes the registered callback only to the originating PR and keeps the access token private", async () => {
  const login = await previewAuth(new Request(`${host}/auth/login`), env);
  const location = new URL(login.headers.get("Location") ?? "");
  expect(location.searchParams.get("redirect_uri")).toBe(callback);
  const state = location.searchParams.get("state");
  const bounce = relay(new Request(`${callback}?code=demo&state=${state}&foo=x`));
  const url = new URL(bounce.headers.get("Location") ?? "");
  expect(url.origin + url.pathname).toBe(`${host}/auth/callback`);
  expect(url.searchParams.get("foo")).toBeNull();
  const headers = { cookie: login.headers.get("set-cookie")?.split(";")[0] ?? "" };
  const foreign = new Request(url.href.replace("pr-28", "pr-32"), { headers });
  expect((await previewAuth(foreign, env)).status).toBe(403);
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(input, init);
    if (r.method === "POST") {
      expect(new URLSearchParams(await r.text()).get("redirect_uri")).toBe(callback);
      return Response.json({ access_token: "private-token" });
    }
    if (r.url.endsWith("/user")) return Response.json({ id: 1, login: "member" });
    return Response.json({ state: "active" });
  });
  vi.stubGlobal("fetch", fetcher);
  const session = await previewAuth(new Request(url, { headers }), env);
  expect(session.status).toBe(303);
  const cookie =
    session.headers
      .getSetCookie()
      .find((s) => s.startsWith("__Host-session="))
      ?.split(";")[0] ?? "";
  expect(cookie).not.toContain("private-token");
  const identity = await previewAuth(new Request(`${host}/identity`, { headers: { cookie } }), env);
  expect(await identity.json()).toEqual({ id: "1", login: "member" });
  expect(fetcher).toHaveBeenCalledTimes(5);
});

it("rejects non-preview origins, arbitrary redirects and public identity requests", async () => {
  for (const origin of [
    "https://other.example",
    `${host}.evil.example`,
    host.replace("https:", "http:"),
  ])
    expect((await previewAuth(new Request(`${origin}/auth/login`), env)).status).toBe(403);
  for (const state of ["https://other.example", "28.evil", "0.abc", "-1.abc"])
    expect(relay(new Request(`${callback}?state=${state}&code=test`)).status).toBe(400);
  expect(relay(new Request(new URL("/identity", callback))).status).toBe(404);
});
