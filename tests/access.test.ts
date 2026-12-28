import { assert, expect, it, vi } from "vitest";
import type { BatchRow, BatchStep, IssueProposal } from "../src/protocol";
import { discordGuild, discordLink } from "../src/protocol";
import { accessRemote } from "../src/server/access-remote";
import { type BatchRemote, decideBatch } from "../src/server/access-review";
import { Discord } from "../src/server/discord";
import { Rejected } from "../src/server/github-user";
import { research } from "../src/server/research";

const first = "100000000000000019",
  second = "100000000000000020";
const prompt = `${discordLink(first)} ${discordLink(second)} 두 신청자를 leetcode09 팀에 초대하고 역할도 부여해 줘.`;
async function preview(text: string) {
  const run = vi.fn(),
    githubRead = vi.fn();
  const answer = await research(
    { run } as unknown as Ai,
    [{ id: "q", role: "user", text, sources: [] }],
    vi.fn(),
    new AbortController().signal,
    undefined,
    true,
    undefined,
    undefined,
    undefined,
    { githubRead },
  );
  expect(run).not.toHaveBeenCalled();
  expect(githubRead).not.toHaveBeenCalled();
  return answer;
}
it("prepares only requested missing team and role changes from public applications", async () => {
  const { issue } = await preview(prompt);
  expect(issue?.state).toBe("draft");
  expect(issue?.batch?.map((row) => row.steps.map((s) => s.kind))).toEqual([
    ["invite", "role"],
    ["role"],
  ]);
  expect(
    (
      await preview(`${discordLink(first)} leetcode09 역할만 부여해 줘`)
    ).issue?.batch?.[0].steps.map((s) => s.kind),
  ).toEqual(["role"]);
  expect((await preview(prompt.replace("leetcode09", "leetcode08"))).issue).toBeUndefined();
});

function requireAccount(row: BatchRow) {
  assert(row.account);
  return row.account;
}
async function setup() {
  let current = (await preview(prompt)).issue as IssueProposal;
  let updated = Date.now();
  const writes = vi.fn(async (_row: BatchRow, step: BatchStep) =>
    step.kind === "invite" ? { member: "pending" as const } : {},
  );
  const inspect = vi.fn(async (row: BatchRow) => ({ account: structuredClone(row.account) }));
  const remote: BatchRemote = { inspect, apply: writes };
  const save = vi.fn(async (from: IssueProposal, to: IssueProposal) => {
    if (JSON.stringify(current) !== JSON.stringify(from)) return false;
    current = structuredClone(to);
    updated = Date.now();
    return true;
  });
  const decide = (action: string, choices?: unknown, revision = current.revision, actor = "dale") =>
    decideBatch(
      current,
      updated,
      { message: "q-reply", revision, action, ...(choices ? { choices } : {}) },
      actor,
      remote,
      save,
    );
  return {
    decide,
    writes,
    inspect,
    save,
    get current() {
      return current;
    },
  };
}
const both = [{ message: first, operations: ["invite", "role"], confirmed: true }];
it("invalidates edited selections, binds approval to the reviewer and excludes unchecked changes", async () => {
  const h = await setup();
  expect(await h.decide("review", [{ ...both[0], confirmed: false }])).toBe(false);
  expect(
    await h.decide("review", [{ message: second, operations: ["invite"], confirmed: true }]),
  ).toBe(false);
  expect(await h.decide("review", both)).toBe(true);
  const rev = h.current.revision;
  expect(await h.decide("revise")).toBe(true);
  expect(await h.decide("review", [{ ...both[0], operations: ["invite"] }])).toBe(true);
  expect(await h.decide("approve", undefined, rev)).toBe(false);
  expect(await h.decide("approve", undefined, h.current.revision, "other")).toBe(false);
  expect(await h.decide("approve", both)).toBe(false);
  expect(h.writes).not.toHaveBeenCalled();
  expect(await h.decide("approve")).toBe(true);
  expect(h.writes).toHaveBeenCalledTimes(1);
  expect(h.current.batch?.flatMap((row) => row.steps.map((s) => s.state))).toEqual([
    "done",
    "excluded",
    "excluded",
  ]);
  expect(h.current.batch?.[0].steps[0].by).toBe("dale");
  expect(await h.decide("approve")).toBe(false);
});

it("reconciles a lost invitation response and requires fresh approval only for remaining work", async () => {
  const h = await setup();
  await h.decide("review", both);
  h.writes.mockRejectedValueOnce(new Error("timeout"));
  await h.decide("approve");
  expect(h.current.state).toBe("retry");
  expect(h.current.batch?.[0].steps[0].state).toBe("unknown");
  h.inspect.mockRejectedValueOnce(new Error("offline"));
  await h.decide("check");
  expect(h.current.state).toBe("retry");
  h.inspect.mockImplementation(async (r) => ({
    account: { ...requireAccount(r), member: "pending" as const },
  }));
  await h.decide("check");
  expect(h.current.batch?.[0].steps.map((s) => s.state)).toEqual(["done", "available"]);
  expect(await h.decide("approve")).toBe(false);
  expect(await h.decide("review", both)).toBe(false);
  expect(await h.decide("review", [{ ...both[0], operations: ["role"] }])).toBe(true);
  await h.decide("approve");
  expect(h.writes.mock.calls.map(([, s]) => s.kind)).toEqual(["invite", "role"]);
  expect(h.current.state).toBe("published");
});
it("keeps successful checkpoints and never proceeds on changed eligibility or identity", async () => {
  const h = await setup();
  await h.decide("review", both);
  h.writes.mockResolvedValueOnce({ member: "pending" }).mockRejectedValueOnce(new Rejected());
  await h.decide("approve");
  expect(h.current.batch?.[0].steps.map((s) => s.state)).toEqual(["done", "failed"]);
  await h.decide("check");
  expect(h.current.batch?.[0].steps.map((s) => s.state)).toEqual(["done", "available"]);
  await h.decide("review", [{ ...both[0], operations: ["role"] }]);
  h.inspect.mockImplementation(async (r) => ({
    account: { ...requireAccount(r), eligible: false },
  }));
  await h.decide("approve");
  expect(h.current.batch?.[0].steps.map((s) => s.state)).toEqual(["done", "held"]);
  expect(h.writes).toHaveBeenCalledTimes(2);
});
it("blocks expired approvals and concurrent double clicks", async () => {
  const h = await setup();
  await h.decide("review", both);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 900001);
  expect(await h.decide("approve")).toBe(false);
  now.mockRestore();
  expect(
    (await Promise.all([h.decide("approve"), h.decide("approve")])).filter(Boolean),
  ).toHaveLength(1);
  expect(h.writes).toHaveBeenCalledTimes(2);
});

it("checks the real service boundaries with mocked accounts and restricts writes to the approved team and role", async () => {
  const sender = "100000000000000901",
    bot = "100000000000000902";
  const role = "1560966412778872902",
    higher = "100000000000000904";
  const send = vi.fn(async (path: string, _data?: unknown, method?: string) => {
    if (path.startsWith("user/")) return Response.json({ role: "admin", state: "active" });
    if (path.startsWith("users/"))
      return Response.json({ type: "User", login: "Example-One", id: 1 });
    if (path.endsWith("leetcode09"))
      return Response.json({ id: 1, slug: "leetcode09", created_at: "2026-01-01T00:00:00Z" });
    if (path === "graphql")
      return Response.json({
        data: {
          organization: {
            sponsorsActivities: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  timestamp: "2026-02-01T00:00:00Z",
                  sponsor: { login: "example-one" },
                  sponsorsTier: { monthlyPriceInDollars: 10 },
                },
              ],
            },
          },
        },
      });
    return method === "PUT"
      ? Response.json({ state: "pending" })
      : new Response(null, { status: 404 });
  });
  const discord = new Discord({ preview: false }, new AbortController().signal);
  vi.spyOn(discord, "resolve").mockResolvedValue({
    id: first,
    type: 11,
    parent_id: "1350901983854198918",
    owner_id: sender,
    name: "신청 (example-one, leetcode09)",
  });
  const request = vi.spyOn(discord, "request").mockImplementation(async (path, _data, method) => {
    if (method === "PUT") return;
    if (path.endsWith("/roles"))
      return [
        { id: role, permissions: "0", name: "leetcode09", managed: false, position: 1 },
        { id: higher, permissions: "268435456", name: "bot", managed: false, position: 2 },
      ];
    if (path.endsWith("@me")) return { bot: true, id: bot };
    if (path.includes("/members/"))
      return { user: { id: path.split("/").at(-1) }, roles: path.endsWith(bot) ? [higher] : [] };
    return { id: first, channel_id: first, author: { id: sender }, content: "" };
  });
  const remote = accessRemote(false, send, () => discord);
  const row = (await preview(prompt)).issue?.batch?.[0];
  assert(row);
  row.account = (await remote.inspect(row, row.steps[1])).account;
  expect(row.account).toMatchObject({ discordId: sender, eligible: true });
  expect(JSON.stringify(row)).not.toContain("monthlyPrice");
  expect(await remote.apply(row, row.steps[0])).toEqual({ member: "pending" });
  expect(send).toHaveBeenLastCalledWith(
    "orgs/DaleStudy/teams/leetcode09/memberships/example-one",
    { role: "member" },
    "PUT",
  );
  await remote.apply(row, row.steps[1]);
  expect(request).toHaveBeenLastCalledWith(
    `/guilds/${discordGuild}/members/${sender}/roles/${role}`,
    undefined,
    "PUT",
  );
});

it("keeps a reply with an uncertain outcome out of retries until it can be matched", async () => {
  const issue = (
    await preview(
      `${discordLink(first)} ${discordLink(second)} 각각 “확인했습니다” 답글을 달고 👍 반응을 추가해 줘.`,
    )
  ).issue;
  assert(issue?.batch);
  const row = issue.batch[0];
  expect(row.steps.map((s) => s.kind)).toEqual(["reply", "reaction"]);
  const writes = vi.fn().mockRejectedValueOnce(new Error("lost"));
  const inspect = vi.fn().mockResolvedValue({ original: row.original });
  let current: IssueProposal = issue;
  const decide = (action: string, choices?: unknown) =>
    decideBatch(
      current,
      Date.now(),
      { message: "q-reply", revision: current.revision, action, choices },
      "dale",
      { inspect, apply: writes },
      async (_, value) => {
        current = value;
        return true;
      },
    );
  await decide("review", [{ message: first, operations: ["reply", "reaction"] }]);
  await decide("approve");
  await decide("check");
  expect(current.state).toBe("retry");
  expect(writes).toHaveBeenCalledTimes(1);
  inspect.mockResolvedValue({ original: row.original, reply: "100000000000000070" });
  await decide("check");
  expect(current.batch?.[0].steps.map((s) => s.state)).toEqual(["done", "available"]);
  expect(current.batch?.[1].steps.every((s) => s.state === "excluded")).toBe(true);
  expect(writes).toHaveBeenCalledTimes(1);
});

it("skips a replaced account after approval and still runs the independent second target", async () => {
  const h = await setup();
  await h.decide("review", [...both, { message: second, operations: ["role"], confirmed: true }]);
  h.inspect.mockImplementationOnce(async (r) => ({
    account: { ...requireAccount(r), githubId: 777 },
  }));
  await h.decide("approve");
  expect(h.current.batch?.flatMap((r) => r.steps.map((s) => s.state))).toEqual([
    "held",
    "held",
    "done",
  ]);
  expect(h.writes).toHaveBeenCalledTimes(1);
  expect(h.writes.mock.calls[0][0].channel).toBe(second);
});
it("reopens an interrupted job with read-only recovery and blocks late writes", async () => {
  const h = await setup();
  await h.decide("review", both);
  const checkpoint = h.save.getMockImplementation();
  assert(checkpoint);
  h.save.mockImplementation(async (from, to) =>
    to.batch?.[0].steps[0].state === "done" ? false : checkpoint(from, to),
  );
  expect(await h.decide("approve")).toBe(false);
  expect(h.current.state).toBe("publishing");
  expect(await h.decide("check")).toBe(false);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 121000);
  h.save.mockImplementation(checkpoint);
  h.inspect.mockImplementation(async (r) => ({
    account: { ...requireAccount(r), member: "pending" as const },
  }));
  try {
    expect(await h.decide("check")).toBe(true);
  } finally {
    now.mockRestore();
  }
  expect(h.current.batch?.[0].steps.map((s) => s.state)).toEqual(["done", "available"]);
  expect(h.writes).toHaveBeenCalledTimes(1);
});
it("does not execute a later operation when the final authorization check is unavailable", async () => {
  const h = await setup();
  await h.decide("review", both);
  h.inspect.mockRejectedValueOnce(new Error("offline"));
  await h.decide("approve");
  expect(h.current.state).toBe("retry");
  expect(h.writes).not.toHaveBeenCalled();
  await h.decide("check");
  expect(h.current.batch?.[0].steps.map((s) => s.state)).toEqual(["available", "available"]);
  expect(h.writes).not.toHaveBeenCalled();
});
it("does not let a quoted reply request trigger identity changes, or propose an explicitly declined role", async () => {
  const a = await preview(`${discordLink(first)} leetcode09 팀에 초대하고 역할 부여는 하지 마.`);
  expect(a.issue?.batch?.[0].steps.map((s) => s.kind)).toEqual(["invite"]);
  const b = await preview(
    `${discordLink(first)} ${discordLink(second)} “팀 초대와 역할 부여”라고 답글을 남겨 줘`,
  );
  expect(b.issue?.batch?.[0].steps.map((s) => s.kind)).toEqual(["reply"]);
});
