import { afterEach, expect, it, vi } from "vitest";
import { discordGuild, type IssueProposal } from "../src/protocol";
import { postDiscord, withDiscord } from "../src/server/discord";
import { research } from "../src/server/research";

const channel = "1280152682044063837";
const other = "1311819804335935558";
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());
it("offers scoped MCP discovery, thread reads and drafts without exposing a live send tool", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await withDiscord({ preview: true, token: "ignored" }, signal, async (tools) => {
    expect(tools.names).toEqual([
      "list_channels",
      "list_threads",
      "list_posts",
      "list_roles",
      "list_members",
      "read_messages",
      "draft_message",
      "draft_thread",
      "draft_reaction",
    ]);
    const channels = await tools.call("list_channels", {});
    expect(channels).not.toContain(other);
    expect(channels).toContain(channel);
    const threads = await tools.call("list_threads", { channel });
    expect(threads).toContain("버튼");
    expect(await tools.call("read_messages", { channel, limit: 3 })).toContain("키보드");
    await expect(tools.call("read_messages", { channel: other })).rejects.toThrow();
    await expect(tools.call("read_messages", { channel: "../users/@me" })).rejects.toThrow();
    await expect(
      tools.call("draft_message", { channel, body: "a".repeat(2001) }),
    ).rejects.toThrow();
    await expect(tools.call("send_message", { channel, body: "send" })).rejects.toThrow();
  });
  expect(fetcher).not.toHaveBeenCalled();
});
it("routes a natural request through tools and cites only retrieved messages", async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce({
      response: JSON.stringify({ name: "read_messages", arguments: { channel, limit: 5 } }),
      usage: { neurons: 3 },
    })
    .mockResolvedValueOnce({ response: "키보드 개선 [1]", usage: { neurons: 4 } });
  const steps: string[] = [];
  const result = await research(
    { run } as unknown as Ai,
    [{ role: "user", id: "1", text: "Discord 달레UI 채널의 최근 대화를 요약해 줘", sources: [] }],
    (s) => steps.push(s),
    signal,
    undefined,
    true,
  );
  expect(result.text).toContain("키보드 개선");
  expect(result.neurons).toBe(7);
  expect(steps.join(" ")).toContain("read_messages");
  expect(result.sources.length).toBeGreaterThan(0);
  expect(steps.join(" ")).not.toContain("저장소 목록");
});
it("invalidates a channel that is no longer allowed before a real write", async () => {
  const fetcher = vi.fn(async () => Response.json([]));
  vi.stubGlobal("fetch", fetcher);
  const issue: IssueProposal = {
    request: "공지",
    board: false,
    repo: "",
    state: "ready",
    draftOnly: false,
    body: "공지",
    revision: crypto.randomUUID(),
    discord: { channel: other, name: "private" },
  };
  await expect(postDiscord(issue, "token")).rejects.toThrow();
  expect(
    fetcher.mock.calls.every((args: unknown[]) => (args[1] as RequestInit)?.method !== "POST"),
  ).toBe(true);
});
it("binds a reply to its target and suppresses all pings", async () => {
  const message = "123456789012345678";
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return Response.json({ channel_id: channel, id: message });
    if (url.endsWith("/channels"))
      return Response.json([
        { id: channel, name: "design", type: 0, guild_id: discordGuild, permission_overwrites: [] },
      ]);
    if (url.endsWith("/roles")) return Response.json([{ id: discordGuild, permissions: "66560" }]);
    return Response.json({
      id: message,
      channel_id: channel,
      author: { username: "abc" },
      content: "질문",
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const issue: IssueProposal = {
    request: "답장",
    board: false,
    repo: "",
    state: "ready",
    draftOnly: false,
    body: "@everyone",
    revision: crypto.randomUUID(),
    discord: { channel, name: "design", reply: message },
  };
  expect(await postDiscord(issue, "token")).toBe(message);
  const posted = fetcher.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posted).toHaveLength(1);
  expect(JSON.parse(String(posted[0][1]?.body))).toMatchObject({
    content: "@everyone",
    enforce_nonce: true,
    allowed_mentions: { parse: [], replied_user: false },
    message_reference: { message_id: message, fail_if_not_exists: true },
  });
});

it("does not expose private channels or their active threads even when the bot can read them", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/roles")) return Response.json([{ id: discordGuild, permissions: "66560" }]);
    if (url.endsWith("/channels"))
      return Response.json([
        {
          id: channel,
          name: "hidden",
          type: 0,
          permission_overwrites: [{ id: discordGuild, deny: "1024", allow: "0" }],
        },
        {
          id: "1229860988170403901",
          name: "no history",
          type: 0,
          permission_overwrites: [{ id: discordGuild, deny: "65536", allow: "0" }],
        },
        {
          id: other,
          name: "admin",
          type: 0,
          permission_overwrites: [{ id: discordGuild, deny: "1024", allow: "0" }],
        },
      ]);
    return Response.json({
      threads: [
        {
          id: "100000000000000011",
          type: 11,
          name: "hidden thread",
          guild_id: discordGuild,
          parent_id: channel,
        },
      ],
    });
  });
  await withDiscord({ preview: false, token: "token" }, signal, async (tools) => {
    expect(await tools.call("list_channels", {})).toBe("[]");
    expect(await tools.call("list_threads", {})).toBe("[]");
    await expect(tools.call("read_messages", { channel })).rejects.toThrow();
  });
});

it("uses Discord as evidence for a GitHub draft without passing message text to search or posting", async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("/orgs/"))
      return Response.json([
        { name: "agent", private: false, default_branch: "main", owner: { login: "DaleStudy" } },
      ]);
    if (url.includes("/search/issues")) return Response.json({ items: [] });
    if (url.includes("/git/trees/")) return Response.json({ tree: [] });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  const run = vi
    .fn()
    .mockResolvedValueOnce({ response: "키보드 포커스 개선", usage: { neurons: 3 } })
    .mockResolvedValueOnce({
      response: JSON.stringify({
        title: "포커스",
        answers: { 배경: "테스트", "할 일": "보완", "완료 조건": "확인" },
      }),
      usage: { neurons: 4 },
    });
  const text = `https://discord.com/channels/${discordGuild}/${channel} 이 대화로 DaleStudy/agent 이슈 초안 작성해 줘`;
  const answer = await research(
    { run } as unknown as Ai,
    [{ role: "user", id: "1", text, sources: [] }],
    vi.fn(),
    signal,
    undefined,
    true,
  );
  expect(answer.issue).toMatchObject({ repo: "agent", state: "draft", draftOnly: true });
  expect(JSON.stringify(run.mock.calls[1])).toContain("키보드 포커스 개선");
  expect(answer.sources[0]).toMatchObject({ simulated: true });
  expect(
    fetcher.mock.calls.every(
      ([url]) =>
        /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//.test(url) &&
        !decodeURIComponent(url).includes("키보드"),
    ),
  ).toBe(true);
});

it("pins a reply to the supplied link and keeps a Discord issue request in GitHub", async () => {
  const { discordRequest, discordChat } = await import("../src/server/discord-chat");
  const text = `https://discord.com/channels/${discordGuild}/${channel}/100000000000000101 여기에 답글 작성`;
  const history = [{ role: "user" as const, id: "1", text, sources: [] }];
  const ask = vi.fn(async () =>
    JSON.stringify({
      name: "draft_message",
      arguments: { channel, reply: "100000000000000102", body: "확인했습니다" },
    }),
  );
  expect(
    (await discordChat({ preview: true }, history, ask, vi.fn(), signal)).issue,
  ).toBeUndefined();
  ask.mockResolvedValueOnce(
    JSON.stringify({
      name: "draft_message",
      arguments: { channel, reply: "100000000000000101", body: "확인했습니다" },
    }),
  );
  const proposal = (await discordChat({ preview: true }, history, ask, vi.fn(), signal)).issue;
  expect(proposal).toMatchObject({
    state: "ready",
    discord: { channel, reply: "100000000000000101" },
  });
  expect(
    discordRequest([{ ...history[0], text: "GitHub에서 Discord 채널 연동 코드를 찾아 줘" }]),
  ).toBe(false);
  expect(discordRequest([{ ...history[0], text: "포럼에 올라온 질문을 이슈와 비교해 줘" }])).toBe(
    true,
  );
  expect(
    discordRequest([{ ...history[0], text: "DaleStudy/agent에 Discord 연동 이슈 만들어 줘" }]),
  ).toBe(false);
  expect(
    discordRequest([
      { ...history[0], role: "assistant", issue: proposal },
      { ...history[0], text: "문장을 짧게 다듬어 줘" },
    ]),
  ).toBe(true);
});

it("makes no requests without a production Discord binding", async () => {
  const run = vi.fn();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const reply = await research(
    { run } as unknown as Ai,
    [{ role: "user", id: "1", text: "Discord 채널 목록", sources: [] }],
    vi.fn(),
    signal,
  );
  expect(reply.text).toContain("아직 준비되지");
  expect(fetcher).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it("discovers new public channels and verifies public thread links against the parent and guild", async () => {
  const added = "123456789876543210",
    archived = "100000000000000015",
    active = "100000000000000016";
  const hidden = "100000000000000017",
    foreign = "100000000000000018",
    locked = "100000000000000019";
  const sample = (id: string) => ({
    id,
    name: "topic",
    type: id === hidden ? 12 : 11,
    parent_id: added,
    guild_id: id === foreign ? other : discordGuild,
    thread_metadata: { archived: id === archived, locked: id === locked },
  });
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("/roles")) return Response.json([{ id: discordGuild, permissions: "1024" }]);
    if (url.endsWith("/channels"))
      return Response.json([
        {
          id: added,
          type: 15,
          name: "new-forum",
          parent_id: null,
          permission_overwrites: [{ id: discordGuild, deny: "0", allow: "65536" }],
        },
        {
          id: channel,
          type: 2,
          name: "private voice",
          permission_overwrites: [{ id: discordGuild, deny: "0", allow: "65536" }],
        },
        {
          id: other,
          type: 0,
          name: "no access",
          permission_overwrites: [{ id: channel, deny: "0", allow: "65536" }],
        },
      ]);
    if (url.endsWith("/active"))
      return Response.json({ threads: [sample(active), sample(hidden), sample(foreign)] });
    if (url.includes("/threads/archived/public"))
      return Response.json({ threads: [sample(archived)] });
    if (url.includes("/messages?"))
      return Response.json([
        {
          id: "100000000000000031",
          channel_id: archived,
          author: { username: "user" },
          content: "공개 글",
        },
      ]);
    return Response.json(sample(url.split("/").at(-1) ?? ""));
  });
  vi.stubGlobal("fetch", fetcher);
  await withDiscord({ preview: false, token: "token" }, signal, async (tools) => {
    expect(JSON.parse(await tools.call("list_channels", {}))).toEqual([
      { id: added, name: "new-forum", parent_id: null, type: 15 },
    ]);
    expect(
      JSON.parse(await tools.call("list_threads", {})).map((r: { id: string }) => r.id),
    ).toEqual([active]);
    expect(await tools.call("list_threads", { channel: added, archived: true })).toContain(
      archived,
    );
    expect(await tools.call("read_messages", { channel: archived })).toContain("공개 글");
    for (const channel of [hidden, foreign, added])
      await expect(tools.call("read_messages", { channel })).rejects.toThrow();
    await expect(tools.call("list_threads", { channel: other, archived: true })).rejects.toThrow();
    await expect(tools.call("draft_message", { channel: locked, body: "안내" })).rejects.toThrow();
    expect(
      JSON.parse(await tools.call("draft_message", { channel: archived, body: "안내" })).destination
        .archived,
    ).toBe(true);
  });
  expect(fetcher.mock.calls.filter(([url]) => url.includes("/messages?"))).toHaveLength(1);
});

it("does not reopen a thread when archiving happened after the user saw the draft", async () => {
  const topic = "123456789876543210";
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") throw new Error("unexpected send");
    if (url.endsWith("/roles")) return Response.json([{ id: discordGuild, permissions: "66560" }]);
    if (url.endsWith("/channels"))
      return Response.json([{ id: channel, name: "parent", type: 0, permission_overwrites: [] }]);
    return Response.json({
      id: topic,
      type: 11,
      name: "thread",
      parent_id: channel,
      guild_id: discordGuild,
      thread_metadata: { archived: true },
    });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(
    postDiscord(
      {
        request: "공지",
        board: false,
        repo: "",
        state: "ready",
        draftOnly: false,
        body: "내용",
        revision: crypto.randomUUID(),
        discord: { channel: topic, name: "thread" },
      },
      "token",
    ),
  ).rejects.toThrow();
  expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
});

it("keeps valid public rooms when Discord also returns partial channel objects", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url.endsWith("/roles")
        ? [{ id: discordGuild, permissions: "66560" }, { id: other }]
        : [
            { id: other, name: null, type: 0 },
            { id: channel, name: "public", type: 0, permission_overwrites: [] },
          ],
    ),
  );
  await withDiscord({ preview: false, token: "test" }, signal, async (tools) => {
    expect(JSON.parse(await tools.call("list_channels", {}))).toEqual([
      { id: channel, name: "public", type: 0 },
    ]);
  });
});
it("passes safe rate limit errors through MCP without the Discord response or token", async () => {
  vi.stubGlobal("fetch", async () => new Response("sensitive response", { status: 429 }));
  await withDiscord({ preview: false, token: "sensitive token" }, signal, async (tools) => {
    await expect(tools.call("list_channels", {})).rejects.toThrow(
      /^Discord 요청 한도에 도달했어요. 잠시 후 다시 시도해 주세요.$/,
    );
  });
});

const repo = {
  name: "daleui",
  owner: { login: "DaleStudy" },
  private: false,
  default_branch: "main",
};
function planner(...results: unknown[]) {
  const run = vi.fn(async (_model: string, _input: unknown) => {
    const result = results.shift();
    if (result === undefined) throw new Error("Unexpected model call");
    return {
      response: typeof result === "string" ? result : JSON.stringify(result),
      usage: { neurons: 4 },
    };
  });
  return {
    run,
    ask: (text: string, history: import("../src/protocol").Message[] = []) =>
      research(
        { run } as unknown as Ai,
        [...history, { id: "user", role: "user", text, sources: [] }],
        vi.fn(),
        signal,
        undefined,
        true,
        undefined,
        undefined,
        undefined,
        { catalog: [repo] },
      ),
  };
}
const messagesTool = { name: "read_messages", arguments: { channel, limit: 1 } };
it("selects tools for implicit conversation requests and asks when the target is unclear", async () => {
  const { ask } = planner({ intent: "tools" }, messagesTool, "포커스를 확인해 주세요 [1]");
  const result = await ask("디자인시스템 참여자들이 최근에 어떤 문제를 논의했어?");
  expect(result.sources[0].url).toContain("discord.com/channels");
  expect(result.text).toContain("포커스");
  const question = await planner({ intent: "clarify", question: "어떤 채널을 확인할까요?" }).ask(
    "확인해 줘",
  );
  expect(question.text).toContain("어떤 채널");
  expect(question.issue).toBeUndefined();
});

const searchTool = { name: "search_issues", arguments: { repo: "daleui", terms: ["focus"] } };
const malformedSearch = {
  name: "search_issues",
  arguments: { repo: "daleui", terms: ["키보드 포커스"] },
};
const draftPrompt =
  "디자인시스템 채널의 최근 공지를 참고해서 컴포넌트를 개선하는 이슈 초안을 작성해 줘. 저장소는 DaleStudy/daleui";

it("prepares a one-turn issue draft after a Discord read and a malformed search", async () => {
  const fetcher = vi.fn(async (url: string, _init: RequestInit) => {
    if (url.includes("/search/issues")) return Response.json({ items: [], total_count: 0 });
    if (url.includes("/git/trees/")) return Response.json({ tree: [] });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  const { ask, run } = planner(
    messagesTool,
    malformedSearch,
    "키보드 포커스 개선이 필요해요 [1].",
    { title: "포커스 개선", answers: { 배경: "테스트", "할 일": "보완", "완료 조건": "확인" } },
  );
  const result = await ask(draftPrompt);
  expect(JSON.stringify(run.mock.calls[2])).toContain("search_issues 입력 오류");
  expect(result.text).toContain("초안을 작성했어요");
  expect(result.issue).toMatchObject({ repo: "daleui", state: "draft", draftOnly: true });
  expect(result.sources.some((source) => source.url.includes("discord.com/channels/"))).toBe(true);
  expect(JSON.stringify(run.mock.calls.at(-1))).toContain("키보드 포커스 개선");
  expect(fetcher.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  expect(
    fetcher.mock.calls
      .filter(([url]) => url.includes("/search/issues"))
      .map(([url]) => new URL(url).searchParams.get("q")),
  ).toEqual(["repo:DaleStudy/daleui is:issue in:title 디자인시스템 채널의"]);
});

it("allows corrected comparisons and still checks for duplicates before drafting", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ items: [], total_count: 0 }))
    .mockResolvedValueOnce(Response.json({ items: [{ number: 7, title: "포커스 개선" }] }));
  vi.stubGlobal("fetch", fetcher);
  const { ask } = planner(messagesTool, malformedSearch, searchTool, "키보드 문제 [1]");
  const result = await ask(`기존 이슈와 대조하고 ${draftPrompt}`);
  expect(result.issue).toMatchObject({ state: "duplicate", draftOnly: true });
  expect(result.sources[0].url).toBe("https://github.com/DaleStudy/daleui/issues/7");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("stops after a second invalid search and never treats it as an empty result", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const { ask } = planner(messagesTool, malformedSearch, {
    name: "search_issues",
    arguments: { repo: "daleui", terms: ["org:another"] },
  });
  const result = await ask(draftPrompt);
  expect(result.issue).toBeUndefined();
  expect(result.text).toContain("등록 여부는 확인하지 못했어요");
  expect(fetcher).not.toHaveBeenCalled();
});

it("combines observed messages with scoped GitHub searches in a single read-only conversation", async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      items: [{ number: 7, title: "Restore focus", body: "keyboard", state: "open" }],
      total_count: 1,
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const { run, ask } = planner(messagesTool, searchTool, "포커스 문제 [1]는 이미 보고됐어요 [2].");
  const result = await ask("디자인시스템 채팅에서 나온 문제를 daleui 이슈와 대조해 줘");
  expect(result.text).toContain("이미 보고");
  expect(result.issue).toBeUndefined();
  expect(result.sources.map((s) => s.url)).toEqual([
    expect.stringContaining("discord.com/channels/"),
    "https://github.com/DaleStudy/daleui/issues/7",
  ]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url, init] = fetcher.mock.calls[0];
  expect(new URL(url).searchParams.get("q")).toBe(
    "repo:DaleStudy/daleui is:issue in:title,body,comments focus",
  );
  expect(init.method).toBe("GET");
  expect(JSON.stringify(run.mock.calls.at(-1))).toContain("Restore focus");
  expect(JSON.stringify(run.mock.calls.at(-1))).toContain("DaleStudy/daleui#7");
  expect(result.neurons).toBe(12);
});

it.each([
  { repo: "other", terms: ["focus"] },
  { repo: "daleui", terms: ["org:another"] },
  { repo: "daleui", terms: ["OR", "focus"] },
  { repo: "daleui", terms: [channel] },
  { repo: "daleui", terms: ["focus"], method: "POST" },
])("rejects out-of-scope search inputs without contacting GitHub: %o", async (args) => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const result = await planner(messagesTool, { name: "search_issues", arguments: args }).ask(
    "Discord 채널 내용을 이슈와 대조해 줘",
  );
  expect(result.text).toContain("확인하지 못했어요");
  expect(result.sources).toHaveLength(1);
  expect(fetcher).not.toHaveBeenCalled();
});
it("distinguishes an empty search from failure and never drafts for negative requests", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ total_count: 0, items: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", fetcher);
  const question = "Discord 채널에서 GitHub 이슈로 등록되지 않은 문제를 찾아줘";
  const empty = await planner(messagesTool, searchTool, "이 검색에서는 찾지 못했어요 [1].").ask(
    question,
  );
  expect(empty.text).toContain("0건 중 0건");
  expect(empty.issue).toBeUndefined();
  const failed = await planner(messagesTool, searchTool).ask(question);
  expect(failed.text).toContain("등록 여부는 확인하지 못했어요");
  expect(failed.text).not.toContain("0건");
  expect(failed.issue).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("stops repeated or excessive reads and denies unrequested drafts", async () => {
  const ask = "Discord 채널 최근 대화를 요약해 줘";
  const repeat = await planner(
    messagesTool,
    {
      name: "read_messages",
      arguments: { limit: 1, channel },
    },
    "포커스 문제 [1]",
  ).ask(ask);
  expect(repeat.text).toContain("포커스 문제");
  expect(repeat.text).toContain("반복");
  const many = await planner(
    ...Array.from({ length: 6 }, (_, i) => ({
      name: "read_messages",
      arguments: { channel, limit: i + 1 },
    })),
  ).ask(ask);
  expect(many.text).toContain("한도");
  expect(many.sources).toHaveLength(2);
  const malicious = await planner(messagesTool, {
    name: "draft_message",
    arguments: { channel, body: "send" },
  }).ask(ask);
  expect(malicious.issue).toBeUndefined();
});

it("recalls the last comparison after reopening a session and can switch targets", async () => {
  const sources = [
    {
      title: "모의 자료 · Discord",
      url: `https://discord.com/channels/${discordGuild}/${channel}/100000000000000101`,
      simulated: true,
    },
    { title: "DaleStudy/daleui#7", url: "https://github.com/DaleStudy/daleui/issues/7" },
  ];
  const history = [
    {
      id: "stored",
      role: "assistant" as const,
      text: "버튼 문제 [1]만 미등록입니다. 색상 문제 [2]는 등록됐어요.",
      sources,
    },
  ];
  const recall = { name: "recall_sources", arguments: {} };
  const follow = planner("버튼 문제 [1]만 남았어요.");
  const resumed = await follow.ask("그중 이슈가 없는 것만 정리해 줘", structuredClone(history));
  expect(resumed.sources).toEqual(sources);
  expect(resumed.text).toContain("버튼");
  expect(resumed.issue).toBeUndefined();
  expect(JSON.stringify(follow.run.mock.calls.at(-1))).not.toContain("search_issues");
  for (const s of sources) expect(JSON.stringify(follow.run.mock.calls.at(-1))).toContain(s.url);
  const recovered = await planner(
    messagesTool,
    messagesTool,
    "버튼 [1]은 이 검색에서 확인되지 않아요.",
  ).ask("그중 이슈가 없는 건 원문을 다시 조회해 줘", history);
  expect(recovered.text).toContain("버튼");
  expect(recovered.sources).toEqual(sources);
  expect(recovered.issue).toBeUndefined();
  const fresh = await planner(messagesTool, "새 메시지 [1]").ask(
    "Discord 디자인시스템 채널 최근 대화만",
    history,
  );
  expect(fresh.sources).toHaveLength(1);
  const unrelated = await planner({ intent: "tools" }, recall).ask(
    "그중 이슈가 없는 것만 정리해 줘",
  );
  expect(unrelated.sources).toEqual([]);
  expect(unrelated.issue).toBeUndefined();
});

const forum = "1513687699729416232";
it("uses role membership alongside forum activity without publishing or inventing source links", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const { ask, run } = planner(
    { name: "list_members", arguments: { role: "코치" } },
    { name: "list_posts", arguments: { channel: forum } },
    "민지의 글 [1]에는 댓글이 두 개 있어요.",
  );
  const result = await ask("Discord 블로그 스터디에서 코치 역할 멤버가 올린 글과 반응을 알려 줘");
  expect(result.sources).toEqual([
    expect.objectContaining({
      url: `https://discord.com/channels/${discordGuild}/100000000000000012/100000000000000012`,
      simulated: true,
    }),
  ]);
  expect(result.text).toContain("댓글");
  expect(JSON.stringify(run.mock.calls.at(-1))).toContain("100000000000000902");
  expect(result.issue).toBeUndefined();
  expect(fetcher).not.toHaveBeenCalled();
});

it("offers only a preview of the requested thread or reaction, bound to the message link", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const link = `https://discord.com/channels/${discordGuild}/${channel}/100000000000000101`;
  const input = { channel, message: "100000000000000101", emoji: "👍" };
  const reaction = { name: "draft_reaction", arguments: input };
  const approve = await planner(reaction).ask(`${link} 이 메시지에 👍 반응 달아 줘`);
  expect(approve.issue).toMatchObject({
    state: "ready",
    discord: {
      action: { kind: "reaction", original: { content: expect.stringContaining("키보드") } },
    },
  });
  const forged = await planner({
    ...reaction,
    arguments: { ...input, message: "100000000000000102" },
  }).ask(`${link} 여기에 👍 반응 추가해 줘`);
  expect(forged.issue).toBeUndefined();
  const read = await planner(reaction).ask(`${link} 이 메시지에 어떤 반응이 달렸어?`);
  expect(read.issue).toBeUndefined();
  const thread = await planner({
    name: "draft_thread",
    arguments: { channel: forum, title: "다음 모임", body: "안건" },
  }).ask("Discord 블로그 스터디에 다음 모임 스레드를 열어 줘. 본문은 안건");
  expect(thread.issue).toMatchObject({
    state: "ready",
    body: "안건",
    discord: { action: { kind: "thread", title: "다음 모임" } },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps the filtered count and its meaning when summarizing a repeated forum read", async () => {
  const tool = {
    name: "list_posts",
    arguments: { channel: forum, from: "2020-01-01", until: "2099-01-01" },
  };
  const { ask, run } = planner(tool, tool, "게시글 [1]");
  const result = await ask("Discord 포럼 글의 반응과 댓글을 알려 줘");
  expect(result.text).toContain("2020-01-01 ~ 2099-01-01");
  expect(JSON.stringify(run.mock.calls.at(-1))).toContain("오늘(한국)");
  expect(result.sources[0].title).toContain("작성자·봇 제외 댓글 2개");
  expect(JSON.stringify(run.mock.calls.at(-1))).toContain("작성자·봇 제외 댓글 2개");
  expect(JSON.stringify(run.mock.calls.at(-1))).toContain("첫 글을 공유합니다");
});

it("continues the duplicate check after the model repeats a successful message read", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ items: [{ number: 12, title: "기존 이슈" }] }));
  vi.stubGlobal("fetch", fetcher);
  const { ask } = planner(messagesTool, messagesTool, "포커스 문제 [1]");
  const result = await ask(draftPrompt);
  expect(result.issue).toMatchObject({ state: "duplicate", draftOnly: true });
  expect(result.sources[0].url).toContain("/issues/12");
  expect(fetcher).toHaveBeenCalledTimes(1);
});
