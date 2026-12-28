import { afterEach, expect, it, vi } from "vitest";
import { authRoute } from "../src/server/auth";
import { research } from "../src/server/research";

afterEach(() => vi.unstubAllGlobals());

it("uses Worker-compatible GitHub requests and does not follow redirects", async () => {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return new Response(null, { status: 302, headers: { location: "https://example.org/" } });
  });
  await expect(research({} as Ai, [], vi.fn(), new AbortController().signal)).rejects.toThrow();
  expect(requests.map((r) => r.redirect)).toEqual(["manual"]);
});

it("validates team membership with the Workers Request implementation", async () => {
  const env = {
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "test",
    SESSION_SECRET: btoa("x".repeat(32)),
  };
  const origin = "https://example.org";
  const start = await authRoute(new Request(`${origin}/auth/login`), env);
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
  const responses = [{ access_token: "test" }, { login: "member", id: 1 }, { state: "active" }];
  const requests: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(input, init);
    requests.push(r);
    return Response.json(responses.shift());
  });
  const callback = new Request(`${origin}/auth/callback?code=code&state=${state}`, {
    headers: { Cookie: start.headers.get("set-cookie")?.split(";")[0] ?? "" },
  });
  const result = await authRoute(callback, env);
  expect(result.status).toBe(303);
  expect(requests.map((r) => r.redirect)).toEqual(["manual", "manual", "manual"]);
  expect(requests[2].url).toBe(
    "https://api.github.com/orgs/DaleStudy/teams/maintainer/memberships/member",
  );
});
