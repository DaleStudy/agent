import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { discordLinkRoute, linked } from "../src/server/discord-link";

const { DB, MIGRATIONS } = env as unknown as {
  DB: D1Database;
  MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};
beforeAll(() => applyD1Migrations(DB, MIGRATIONS));
afterEach(() => vi.unstubAllGlobals());
const client = "100000000000000060",
  user = "100000000000000061";
const bindings = {
  DB,
  DISCORD_RESEARCH_CHANNEL: "all",
  DISCORD_CLIENT_ID: client,
  DISCORD_TOKEN: "test-bot",
};
const call = (path: string, owner: string, cookie = "first") =>
  discordLinkRoute(
    new Request(`https://agent.dalestudy.com/api/discord/${path}`, {
      method: path.startsWith("callback") ? "GET" : "POST",
      headers: { cookie: `__Host-session=${cookie}` },
    }),
    bindings,
    owner,
  );
async function start(owner: string) {
  const { url } = await (await call("link", owner)).json<{ url: string }>();
  const params = new URL(url).searchParams;
  expect(params.get("scope")).toBe("identify");
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("code_challenge")).toHaveLength(43);
  return `callback?state=${params.get("state")}`;
}
it("consumes state only for its login, checks membership and uniqueness and discards credentials", async () => {
  let joined = true;
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/token")) {
      expect((init.body as URLSearchParams).get("code_verifier")).toHaveLength(43);
      return Response.json({ token_type: "Bearer", access_token: "discard-me", scope: "identify" });
    }
    if (url.endsWith("/@me")) return Response.json({ id: user });
    if (!joined) return new Response(null, { status: 404 });
    return Response.json({ user: { id: user }, roles: [] });
  });
  vi.stubGlobal("fetch", fetcher);
  const pending = await start("42");
  await call(`${pending}&code=bad`, "another");
  await call(`${pending}&code=bad`, "42", "different");
  expect(fetcher).not.toHaveBeenCalled();
  expect((await call(`${pending}&code=valid`, "42")).headers.get("location")).toContain("linked");
  const first = await linked(DB, "42");
  expect(first?.member).toBe(user);
  expect(JSON.stringify(first)).not.toContain("discard-me");
  const conflict = await start("another");
  await call(`${conflict}&code=repeat`, "another");
  expect(await linked(DB, "another")).toBeNull();
  await call("unlink", "42");
  await call(`${pending}&code=replay`, "42");
  expect(await linked(DB, "42")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(6);
  const cancel = await start("42");
  await call(`${cancel}&error=access_denied`, "42");
  await call(`${cancel}&code=replay`, "42");
  expect(fetcher).toHaveBeenCalledTimes(6);
  joined = false;
  await call(`${await start("42")}&code=left`, "42");
  expect(await linked(DB, "42")).toBeNull();
  joined = true;
  await call(`${await start("42")}&code=ok`, "42");
  expect((await linked(DB, "42"))?.version).not.toEqual(first?.version);
  expect(
    (await DB.prepare("SELECT action FROM discord_events ORDER BY seq").all()).results.map(
      (r) => r.action,
    ),
  ).toEqual(["link", "unlink", "link"]);
  expect(await DB.prepare("SELECT * FROM discord_states").first()).toBeNull();
});
