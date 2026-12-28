import { afterEach, expect, it, vi } from "vitest";
import { authRoute } from "../src/server/auth";
import { githubClient, research } from "../src/server/research";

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

it("simulates GitHub writes only in previews and never sends them to GitHub", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const signal = new AbortController().signal;
  const preview = githubClient(signal, true);
  const live = githubClient(signal, false);
  for (const [method, path] of [
    ["POST", "repos/DaleStudy/agent/issues"],
    ["PATCH", "repos/DaleStudy/agent/issues/1"],
    ["PUT", "repos/DaleStudy/agent/contents/README.md"],
    ["DELETE", "repos/DaleStudy/agent/git/refs/heads/demo"],
    ["POST", "graphql"],
  ] as const) {
    expect(await (await preview(path, { method })).json()).toEqual({
      simulated: true,
      method,
      path,
    });
    await expect(live(path, { method })).rejects.toThrow("읽기 전용");
  }
  expect(send).not.toHaveBeenCalled();
  send.mockResolvedValueOnce(Response.json([]));
  await preview("orgs/DaleStudy/repos");
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(
    "https://api.github.com/orgs/DaleStudy/repos",
    expect.objectContaining({ method: "GET" }),
  );
});

it("recovers exhausted API reads only for the public GitHub host and counts both attempts", async () => {
  const { metrics } = await import("../src/server/metrics");
  const stats = metrics();
  const fallback = vi.fn(async () => Response.json({ tree: [] }));
  vi.stubGlobal(
    "fetch",
    async () => new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
  );
  const read = githubClient(new AbortController().signal, true, stats, fallback);
  const path = "repos/DaleStudy/coffee/git/trees/main?recursive=1";
  expect(await (await read(path)).json()).toEqual({ tree: [] });
  expect(stats).toMatchObject({ github: 2, githubErrors: 1 });
  await expect(
    read("DaleStudy/coffee/main/README.md", { host: "raw.githubusercontent.com" }),
  ).rejects.toThrow("한도");
  expect(fallback).toHaveBeenCalledExactlyOnceWith(path);
});
