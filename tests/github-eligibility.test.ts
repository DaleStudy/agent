import { expect, it, vi } from "vitest";
import { discordLink } from "../src/protocol";
import { checkEligibility } from "../src/server/github-eligibility";

const thread = "100000000000000019";
const link = discordLink(thread, thread);
const question = `${link} 이 신청자의 팀 가입과 후원 자격을 확인해 줘`;
const owner = "100000000000000900";
const room = {
  id: thread,
  parent_id: "1350901983854198918",
  owner_id: owner,
  type: 11,
  name: "신청 (Applicant, leetcode09)",
};
const post = { id: thread, channel_id: thread, author: { id: owner }, content: "private text" };
const event = {
  timestamp: "2026-09-05T00:00:00Z",
  sponsor: { login: "Applicant" },
  sponsorsTier: { monthlyPriceInDollars: 3 },
};
const page = (nodes: unknown[], more = false) => ({
  data: {
    organization: {
      sponsorsActivities: {
        nodes,
        pageInfo: { hasNextPage: more, endCursor: more ? "next" : null },
      },
    },
  },
});
function setup(state = "missing", pages: unknown[] = [page([event])], role = "admin") {
  const discord = { resolve: vi.fn(async () => room), request: vi.fn(async () => post) };
  const send = vi.fn(async (path: string, data?: unknown) => {
    if (path === "orgs/DaleStudy/teams/leetcode09")
      return Response.json({ slug: "leetcode09", created_at: "2026-09-01T00:00:00Z" });
    if (path === "orgs/DaleStudy/teams/leetcode09/memberships/applicant")
      return state === "missing" ? new Response(null, { status: 404 }) : Response.json({ state });
    if (path === "users/applicant") return Response.json({ login: "Applicant", type: "User" });
    if (path === "user/memberships/orgs/DaleStudy") return Response.json({ role, state: "active" });
    if (path === "graphql" && data) return Response.json(pages.shift());
    throw Error("unexpected");
  });
  return {
    discord,
    send,
    check: (text = question, preview = false) => checkEligibility(text, preview, send, discord),
  };
}
it.each([
  ["active", "이미 가입"],
  ["pending", "초대 대기"],
])("avoids requesting payment records for %s", async (state, label) => {
  const { check, send } = setup(state);
  expect((await check()).text).toContain(label);
  expect(send.mock.calls.every(([path, data]) => path !== "graphql" && !data)).toBe(true);
});
it("binds a public application to its owner, team and starter before reading GitHub", async () => {
  const { check, send, discord } = setup();
  for (const changed of [
    { type: 12 },
    { parent_id: "wrong" },
    { name: "(Applicant, another)" },
    { owner_id: "other" },
  ]) {
    discord.resolve.mockResolvedValueOnce({ ...room, ...changed });
    expect((await check()).text).toContain("확인");
  }
  discord.request.mockResolvedValueOnce({ ...post, content: "(other, leetcode09)" });
  expect((await check()).text).toContain("확인");
  for (const text of [
    "@someone 팀 가입 자격 확인",
    `${question} ${link}`,
    question.replace(`${thread}/`, "123456789123456789/"),
    question.replace("775115965964222492", "123456789123456789"),
  ]) {
    expect((await check(text)).text).toContain("신청");
  }
  expect(send).not.toHaveBeenCalled();
});
it("sums only qualifying events across pages and exposes only the verdict", async () => {
  const { check, send } = setup("missing", [page([event], true), page([event])]);
  const result = await check();
  expect(result.text).toContain("자격 충족");
  expect(JSON.stringify(result)).not.toMatch(/Applicant|monthlyPrice|2026-09|private text/i);
  expect(send.mock.calls.filter(([path]) => path === "graphql")).toHaveLength(2);
  expect(
    send.mock.calls.every(([, data]) => !data || !JSON.stringify(data).includes("mutation")),
  ).toBe(true);
  expect(
    (
      await setup("missing", [
        page([
          event,
          { ...event, sponsor: { login: "other" } },
          { ...event, timestamp: "2025-01-01T00:00:00Z" },
        ]),
      ]).check()
    ).text,
  ).toContain("자격 미충족");
});
it("does not classify inaccessible or incomplete records as ineligible", async () => {
  const limited = setup("missing", [], "member");
  expect((await limited.check()).text).toContain("조회 실패");
  expect(limited.send.mock.calls.some(([path]) => path === "graphql")).toBe(false);
  for (const pages of [
    [{ errors: [{ type: "FORBIDDEN", message: "secret" }] }],
    [page([], true)],
    [page([null])],
  ]) {
    const result = await setup("missing", pages).check();
    expect(result.text).toContain("조회 실패");
    expect(JSON.stringify(result)).not.toMatch(/secret|미충족/);
  }
});
it("never makes a network request for preview eligibility", async () => {
  const { send, check, discord } = setup();
  expect((await check(question, true)).text).toContain("모의 자료");
  expect(send).not.toHaveBeenCalled();
  expect(discord.resolve).not.toHaveBeenCalled();
});
