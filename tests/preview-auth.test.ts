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

it("limits quota retries to GET requests for public DaleStudy repositories without forwarding credentials or redirects", async () => {
  const start = await previewAuth(new Request(`${host}/auth/login`), env);
  const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state");
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(input, init);
    if (r.method === "POST") return Response.json({ access_token: "test-token" });
    expect(r.headers.get("Authorization")).toBe("Bearer test-token");
    expect(r.redirect).toBe("manual");
    const url = new URL(r.url);
    expect(url.origin).toBe("https://api.github.com");
    if (url.pathname === "/user") return Response.json({ id: 3, login: "dale" });
    if (url.pathname.includes("/memberships/")) return Response.json({ state: "active" });
    if (url.pathname.endsWith("/repos"))
      return Response.json(
        ["coffee", "secret"].map((name) => ({
          name,
          owner: { login: "DaleStudy" },
          private: name === "secret",
          default_branch: "main",
        })),
      );
    paths.push(url.pathname + decodeURIComponent(url.search));
    if (url.pathname.endsWith("/timeline"))
      return Response.json([
        { event: "cross-referenced", source: { title: "secret" } },
        {
          event: "review_requested",
          requested_reviewer: { login: "user", type: "User", email: "secret" },
        },
      ]);
    if (url.pathname.endsWith("/requested_reviewers"))
      return Response.json({ users: [], teams: [] });
    if (url.pathname.endsWith("/comments")) return Response.json([]);
    return Response.json({ tree: [] }, { headers: { "Set-Cookie": "unsafe" } });
  });
  const login = await previewAuth(
    new Request(`${host}/auth/callback?code=abc&state=${state}`, {
      headers: { cookie: start.headers.get("set-cookie")?.split(";")[0] ?? "" },
    }),
    env,
  );
  const cookie =
    login.headers
      .getSetCookie()
      .find((c) => c.startsWith("__Host-session="))
      ?.split(";")[0] ?? "";
  const read = (path: string, method = "GET") =>
    previewAuth(
      new Request(`${host}/public-read?${new URLSearchParams({ path })}`, {
        headers: { cookie },
        method,
      }),
      env,
    );
  const tree = "repos/DaleStudy/coffee/git/trees/main?recursive=1";
  for (const path of [
    "repos/DaleStudy/secret/issues/1",
    "repos/DaleStudy/secret/issues/1/timeline",
    "orgs/DaleStudy/teams/leetcode09/memberships/applicant",
    "graphql",
    "repos/DaleStudy/coffee/contents/a",
    "repos/DaleStudy/coffee/git/trees/..",
    "search/issues?q=org:DaleStudy+is:issue+in:title+is:private",
    "https://other.example/",
    "user",
  ]) {
    expect((await read(path)).status).toBe(403);
  }
  expect((await read(tree, "POST")).status).toBe(403);
  expect(paths).toHaveLength(0);
  const result = await read(tree);
  expect(result.headers.has("Set-Cookie")).toBe(false);
  expect(await result.json()).toEqual({ tree: [] });
  expect(
    (await read("search/issues?q=repo:DaleStudy/coffee+is:issue+in:title+sample")).status,
  ).toBe(200);
  expect(paths).toEqual([
    `/${tree}`,
    "/search/issues?q=repo:DaleStudy/coffee+is:issue+in:title+sample+is:public",
  ]);

  const root = "repos/DaleStudy/coffee";
  const events = await read(`${root}/issues/1/timeline?page=2&unknown=1`);
  expect(await events.json()).toEqual([
    { event: "cross-referenced" },
    { event: "review_requested", requested_reviewer: { login: "user", type: "User" } },
  ]);
  expect(paths.at(-1)).toBe(`/${root}/issues/1/timeline?page=2`);
  expect((await read(`${root}/pulls/1/requested_reviewers`)).status).toBe(200);
  for (const kind of ["issues", "pulls"]) {
    expect((await read(`${root}/${kind}/comments?since=2026-12-01&direction=desc`)).status).toBe(
      200,
    );
    expect(paths.at(-1)).toContain("since=2026-12-01&direction=desc");
  }
});
