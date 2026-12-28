import { Buffer } from "node:buffer";
import { afterEach, expect, test, vi } from "vitest";
import { authenticate, authRoute } from "../src/server/auth";

const origin = "https://agent.dalestudy.com";
const env = {
  GITHUB_CLIENT_ID: "client",
  GITHUB_CLIENT_SECRET: "secret",
  SESSION_SECRET: btoa("x".repeat(32)),
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function startLogin() {
  const response = await authRoute(new Request(`${origin}/auth/login`), env);
  const location = new URL(response.headers.get("location") ?? "");
  const cookie = response.headers.get("set-cookie") ?? "";
  const state = location.searchParams.get("state");
  const callback = new Request(`${origin}/auth/callback?code=code&state=${state}`, {
    headers: { cookie: cookie.split(";")[0] },
  });
  return { location, cookie, callback };
}

test("GitHub App login binds state and an S256 challenge to a host-only cookie", async () => {
  const { location, cookie } = await startLogin();
  expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
  expect(location.searchParams.get("client_id")).toBe(env.GITHUB_CLIENT_ID);
  expect(location.searchParams.get("redirect_uri")).toBe(`${origin}/auth/callback`);
  expect(location.searchParams.get("state")).toMatch(/^[\w-]{43}$/);
  expect(location.searchParams.get("code_challenge_method")).toBe("S256");
  expect(location.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/);
  expect(cookie).toMatch(/^__Host-.*HttpOnly.*Secure.*SameSite=Lax.*Path=\//);
});

function github(org = { state: "active", role: "member" }) {
  const membership = vi.fn(async () => Response.json({ state: "active" }));
  const exchange = vi.fn(async (_request: Request) =>
    Response.json({ access_token: "user-token", expires_in: 60 }),
  );
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url === "https://github.com/login/oauth/access_token" && request.method === "POST")
      return exchange(request);
    if (request.headers.get("authorization") !== "Bearer user-token")
      return new Response(null, { status: 401 });
    if (request.url === "https://api.github.com/user")
      return Response.json({ id: 123, login: "user" });
    if (request.url === "https://api.github.com/orgs/DaleStudy/teams/maintainer/memberships/user")
      return membership();
    if (request.url.endsWith("/user/memberships/orgs/DaleStudy")) return Response.json(org);
    if (request.url.endsWith("/orgs/DaleStudy/repos?type=public&per_page=100")) {
      const repo = {
        name: "coffee",
        default_branch: "main",
        private: false,
        owner: { login: "DaleStudy" },
        archived: true,
        has_issues: false,
        other: "ignored",
      };
      return Response.json([
        repo,
        { ...repo, name: "private", private: true },
        { ...repo, owner: { login: "other" } },
      ]);
    }
    return new Response(null, { status: 404 });
  });
  return { exchange, membership };
}

test.each([
  ["admin", "active", true],
  ["member", "active", false],
  ["admin", "pending", false],
] as const)("checks organization %s with %s membership", async (role, state, admin) => {
  github({ role, state });
  const request = sessionRequest(await authRoute((await startLogin()).callback, env));
  expect((await authenticate(request, env, true))?.admin).toBe(admin);
});
test("exposes only the public catalog and issue capabilities to research", async () => {
  github();
  const request = sessionRequest(await authRoute((await startLogin()).callback, env));
  expect((await authenticate(request, env, false, true))?.catalog).toEqual([
    {
      name: "coffee",
      default_branch: "main",
      private: false,
      owner: { login: "DaleStudy" },
      archived: true,
      has_issues: false,
    },
  ]);
});

function sessionRequest(response: Response) {
  const cookie = response.headers.getSetCookie().find((item) => item.startsWith("__Host-session="));
  expect(cookie).toMatch(
    /^__Host-session=.+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=60$/,
  );
  expect(cookie).not.toContain("user-token");
  return new Request(origin, { headers: { cookie: cookie?.split(";")[0] ?? "" } });
}

test("only an active maintainer can open a session and retain access", async () => {
  const { exchange, membership } = github();
  const { location, callback } = await startLogin();
  const response = await authRoute(callback, env);
  expect(response.status).toBe(303);
  const body = new URLSearchParams(await exchange.mock.calls[0][0].text());
  expect(body.get("code")).toBe("code");
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(body.get("code_verifier") ?? ""),
  );
  expect(Buffer.from(hash).toString("base64url")).toBe(location.searchParams.get("code_challenge"));
  const request = sessionRequest(response);
  expect(await authenticate(request, env)).toEqual({ id: "123", login: "user" });
  membership.mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect(await authenticate(request, env)).toBeNull();
});

test("a callback requires a matching, unexpired login before exchanging the code", async () => {
  vi.useFakeTimers();
  const { exchange } = github();
  const { callback } = await startLogin();
  const wrong = new Request(`${callback.url}x`, { headers: callback.headers });
  expect((await authRoute(wrong, env)).status).toBe(403);
  vi.advanceTimersByTime(600_000);
  expect((await authRoute(callback, env)).status).toBe(403);
  expect(exchange).not.toHaveBeenCalled();
});

test("pending members and GitHub failures cannot create a session", async () => {
  const { membership } = github();
  membership.mockResolvedValueOnce(Response.json({ state: "pending" }));
  membership.mockRejectedValueOnce(new Error("network"));
  for (const attempt of [await startLogin(), await startLogin()]) {
    const response = await authRoute(attempt.callback, env);
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).not.toContain("__Host-session=");
  }
});

test("session expiry and tampering are rejected even when the client still sends the cookie", async () => {
  vi.useFakeTimers();
  github();
  const { callback } = await startLogin();
  const request = sessionRequest(await authRoute(callback, env));
  const cookie = request.headers.get("cookie") ?? "";
  const tampered = new Request(origin, {
    headers: { cookie: cookie.replace(/=./, (pair) => (pair === "=A" ? "=B" : "=A")) },
  });
  expect(await authenticate(tampered, env)).toBeNull();
  vi.advanceTimersByTime(60_000);
  expect(await authenticate(request, env)).toBeNull();
});

test("logout clears both cookies on POST only", async () => {
  const url = `${origin}/auth/logout`;
  const response = await authRoute(new Request(url, { method: "POST" }), env);
  expect(response.status).toBe(303);
  const cookies = response.headers.getSetCookie();
  expect(cookies).toContainEqual(expect.stringMatching(/^__Host-session=;.*Max-Age=0/));
  expect(cookies).toContainEqual(expect.stringMatching(/^__Host-oauth=;.*Max-Age=0/));
  expect((await authRoute(new Request(url), env)).headers.has("set-cookie")).toBe(false);
});
