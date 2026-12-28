import { expect, it, vi } from "vitest";
import { discordGuild } from "../src/protocol";
import { withDiscord } from "../src/server/discord";

it("builds native Worker requests and rejects redirects without forwarding the bot token", async () => {
  const requests: Request[] = [];
  let redirect = false;
  const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.endsWith("/roles"))
      return Response.json([{ id: discordGuild, permissions: "66560" }]);
    if (redirect) return Response.redirect("https://example.org/", 302);
    return Response.json([
      {
        id: "123456789012345678",
        type: 0,
        name: "public",
        permission_overwrites: [],
        guild_id: discordGuild,
      },
    ]);
  });
  const list = () =>
    withDiscord({ preview: false, token: "test-only" }, new AbortController().signal, (tools) =>
      tools.call("list_channels", {}),
    );
  try {
    expect(await list()).toContain("public");
    redirect = true;
    await expect(list()).rejects.toThrow();
    expect(requests).toHaveLength(4);
    for (const request of requests) {
      expect(new URL(request.url).origin).toBe("https://discord.com");
      expect(request.redirect).toBe("manual");
      expect(request.headers.has("Authorization")).toBe(true);
    }
  } finally {
    mock.mockRestore();
  }
});

it("validates emoji and prepares a simulated reaction in the Worker runtime", async () => {
  await withDiscord({ preview: true }, new AbortController().signal, async (tools) => {
    const draft = await tools.call("draft_reaction", {
      channel: "1280152682044063837",
      message: "100000000000000101",
      emoji: "👍🏽",
    });
    expect(JSON.parse(draft).destination.action.emoji).toBe("👍🏽");
  });
});
