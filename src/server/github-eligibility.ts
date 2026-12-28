import { z } from "zod";
import { discordGuild, discordLink, type Source } from "../protocol";
import type { Discord } from "./discord";
import { id } from "./discord-data";
import { graphClient, type Send } from "./github-user";

export const team = "leetcode09";
const forum = "1350901983854198918";
const sample = "100000000000000019";
const minimum = 5;
const starter = z.object({
  id,
  channel_id: id,
  author: z.object({ id, bot: z.literal(false).optional() }),
  webhook_id: z.never().optional(),
  content: z.string(),
});
const date = z.iso.datetime({ offset: true });
const events = z.object({
  nodes: z.array(
    z.object({
      timestamp: date,
      sponsor: z.object({ login: z.string() }).nullable(),
      sponsorsTier: z.object({ monthlyPriceInDollars: z.number().nonnegative() }).nullable(),
    }),
  ),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
});
const query = `query($cursor:String){
 organization(login:"DaleStudy"){
 sponsorsActivities(first:100,after:$cursor,period:ALL,includePrivate:true,actions:[NEW_SPONSORSHIP]){
 nodes{timestamp sponsorsTier{monthlyPriceInDollars} sponsor{... on User{login} ... on Organization{login}}}
 pageInfo{hasNextPage endCursor}
 }
 }
}`;
type Reader = Pick<Discord, "resolve" | "request">;
export function eligibilityRequest(text: string) {
  if (
    /discord\.com\/channels\//i.test(text) &&
    /가입했|가입해 있|이미 가입|초대 대기|가입 여부|가입 상태|가입 가능|멤버인지/.test(text)
  )
    return true;
  return /(?:팀|스터디|leetcode\d+|신청자?|후원).{0,32}(?:자격|가입 여부|가입 상태|가입했|초대 대기|조건 충족|멤버십)|가입\s*(?:자격|조건)|eligibility|team membership/i.test(
    text,
  );
}

export async function applicant(discord: Reader, thread: string) {
  const room = await discord.resolve(thread);
  if (room.id !== thread || room.type !== 11 || room.parent_id !== forum || !room.owner_id) return;
  const message = starter.parse(await discord.request(`/channels/${thread}/messages/${thread}`));
  if (message.id !== thread || message.channel_id !== thread || message.author.id !== room.owner_id)
    return;
  const names = new Set<string>();
  for (const match of [room.name, message.content]
    .join("\n")
    .matchAll(/\(\s*([^,()]+?)\s*,\s*([^()]+?)\s*\)/g)) {
    if (
      match[2].toLowerCase() !== team ||
      !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(match[1])
    )
      return;
    names.add(match[1].toLowerCase());
  }
  if (names.size === 1) return { login: [...names][0], discordId: room.owner_id };
}
export async function qualifies(send: Send, login: string, since: number) {
  const read = graphClient(send);
  let cursor: string | null = null;
  let total = 0;
  let incomplete = false;
  for (let i = 0; i < 10; i++) {
    const data = await read<{ organization: { sponsorsActivities: unknown } }>(query, { cursor });
    const { nodes, pageInfo } = events.parse(data.organization.sponsorsActivities);
    for (const node of nodes) {
      if (Date.parse(node.timestamp) < since) continue;
      if (!node.sponsor) {
        incomplete = true;
        continue;
      }
      if (node.sponsor.login.toLowerCase() !== login) continue;
      if (!node.sponsorsTier) {
        incomplete = true;
        continue;
      }
      total += node.sponsorsTier.monthlyPriceInDollars;
    }
    if (total >= minimum) return true;
    if (!pageInfo.hasNextPage) return incomplete ? undefined : false;
    if (!pageInfo.endCursor || pageInfo.endCursor === cursor) return;
    cursor = pageInfo.endCursor;
  }
}
async function status(send: Send, login: string, checkSponsorship: boolean) {
  const path = `orgs/DaleStudy/teams/${team}`;
  async function get(path: string) {
    const res = await send(path);
    if (!res.ok) throw new Error();
    return res.json<unknown>();
  }
  const info = z.object({ slug: z.literal(team), created_at: date }).parse(await get(path));
  const member = await send(`${path}/memberships/${login}`);
  if (member.ok) {
    const { state } = z.object({ state: z.enum(["active", "pending"]) }).parse(await member.json());
    return state === "active" ? "이미 가입" : "초대 대기";
  }
  if (member.status !== 404) return;
  const user = z
    .object({ login: z.string(), type: z.literal("User") })
    .parse(await get(`users/${login}`));
  if (user.login.toLowerCase() !== login) return;
  if (!checkSponsorship) return "미가입";
  z.object({ state: z.literal("active"), role: z.literal("admin") }).parse(
    await get("user/memberships/orgs/DaleStudy"),
  );
  const qualified = await qualifies(send, login, Date.parse(info.created_at));
  if (qualified !== undefined) return qualified ? "자격 충족" : "자격 미충족";
}

export async function checkEligibility(
  question: string,
  preview: boolean,
  send: Send,
  discord: Reader,
): Promise<{ text: string; sources: Source[] }> {
  const links = [
    ...question.matchAll(
      /https:\/\/discord\.com\/channels\/(\d+)\/(\d{15,20})(?:\/(\d{15,20}))?(?![\d/])/gi,
    ),
  ];
  const [, guild, thread, message] = links[0] ?? [];
  const invalid = {
    text: `${team} 공개 신청 글 하나의 링크와 신청 형식을 확인해 주세요. 제목 또는 첫 글에 (GitHub 아이디, ${team})이 필요해요.`,
    sources: [],
  };
  if (
    !eligibilityRequest(question) ||
    links.length !== 1 ||
    guild !== discordGuild ||
    (message && message !== thread) ||
    [...question.matchAll(/leetcode\d+/gi)].some((m) => m[0].toLowerCase() !== team)
  )
    return invalid;
  const marker = preview ? "모의 자료 · " : "";
  const sources = [
    {
      title: `${marker + team} 공개 신청 글`,
      url: discordLink(thread, thread),
      simulated: preview,
    },
  ];
  const checkSponsorship = /자격|후원|조건|eligibility/i.test(question);
  if (preview)
    return thread === sample
      ? { text: marker + team + (checkSponsorship ? " 자격 충족 [1]" : " 미가입 [1]"), sources }
      : invalid;
  const login = await applicant(discord, thread).catch(() => null);
  if (login === null)
    return {
      text: "신청 글 조회 실패. Discord 연결과 공개 글 접근 권한을 확인해 주세요.",
      sources: [],
    };
  if (!login) return invalid;
  const result = await status(send, login.login, checkSponsorship).catch(() => undefined);
  return {
    text: `${team} · ${result ?? "조회 실패. GitHub 계정과 팀·후원 조회 권한을 확인해 주세요."} [1]`,
    sources,
  };
}
