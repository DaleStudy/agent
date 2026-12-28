import {
  type BatchRow,
  type BatchStep,
  discordGuild,
  discordLink,
  type IssueProposal,
  type Message,
  type Source,
} from "../protocol";
import { inspectMessage } from "./access-messages";
import { fixture, inspectAccount } from "./access-remote";
import type { Discord } from "./discord";
import { reactionInput } from "./discord-actions";
import { team } from "./github-eligibility";
import type { Send } from "./github-user";

export async function prepareBatch(
  messages: Message[],
  preview: boolean,
  read: Send,
  discord: () => Discord,
  step: (label: string) => void,
): Promise<{ text: string; sources: Source[]; issue?: IssueProposal } | undefined> {
  const question = messages.at(-1)?.text ?? "";
  const request = question.replace(/["“‘「]([^"”’」]+)["”’」]/gu, "");
  const declineInvite = /초대(?:는|를|만)?\s*(?:하지|말고|빼|제외|안 |금지)|do not invite/i.test(
    request,
  );
  const declineRole =
    /역할(?:을|은|만)?\s*(?:부여|추가|지급)?(?:는|를)?\s*(?:하지|말고|빼|제외|안 |금지)|do not (?:grant|assign)/i.test(
      request,
    );
  const invite =
    !declineInvite &&
    /(?:초대|invite)(?!\s*(?:대기|상태|여부|내역|했|받|하지|말고|제외))/i.test(request) &&
    /팀|신청|leetcode|team/i.test(request);
  const role =
    !declineRole &&
    /역할(?:을|도|만|까지)?\s*(?:부여|추가|지급|줘|주세요|달아)|(?:assign|give|grant).{0,20}role/i.test(
      request,
    );
  const accountAction = invite || role;
  const wantsReply =
    /답글|답장|reply/i.test(request) && /달|남|써|작성|보내|전송|reply/i.test(request);
  const wantsReaction = /반응|리액션|reaction/i.test(request) && /달|남|추가|붙|add/i.test(request);
  const many = (request.match(/discord\.com\/channels\//g)?.length ?? 0) > 1;
  if (!accountAction && !(wantsReply && wantsReaction) && !(many && (wantsReply || wantsReaction)))
    return;
  const texts = [...question.matchAll(/["“‘「]([^"”’」]+)["”’」]/gu)];
  const icons = Array.from(new Intl.Segmenter().segment(request), (s) => s.segment).filter((s) =>
    /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s),
  );
  if (
    (wantsReply && (texts.length !== 1 || !texts[0][1].trim() || texts[0][1].length > 2000)) ||
    (wantsReaction &&
      (icons.length !== 1 || !reactionInput.shape.emoji.safeParse(icons[0]).success))
  )
    return { text: "답글은 따옴표 안에, 반응은 이모지 하나로 지정해 주세요.", sources: [] };
  const invalid = {
    text: !accountAction
      ? "DaleStudy 공개 메시지 링크를 1~5개 지정해 주세요."
      : `${team} 팀 초대와 역할 부여는 공개 신청 글 링크를 한 번에 1~5개 지정해 주세요. 신청 글마다 GitHub 계정 하나가 필요해요.`,
    sources: [],
  };
  const links = [
    ...request.matchAll(
      /https:\/\/discord\.com\/channels\/(\d+)\/(\d{15,20})(?:\/(\d{15,20}))?(?![\d/])/gi,
    ),
  ];
  const previous = messages.slice(0, -1).findLast((m) => m.role === "assistant");
  if (!links.length && previous && /그|이 신청|앞서|방금/.test(question)) {
    for (const source of previous.sources) {
      if (source.title.endsWith("공개 신청 글"))
        links.push(
          ...source.url.matchAll(
            /https:\/\/discord\.com\/channels\/(\d+)\/(\d{15,20})(?:\/(\d{15,20}))?/gi,
          ),
        );
    }
  }
  if (
    !links.length ||
    links.length > 5 ||
    links.some(
      ([, guild, thread, message]) =>
        guild !== discordGuild ||
        (accountAction
          ? message && thread !== message
          : !message && !/신청/.test(question) && !preview),
    ) ||
    [...question.matchAll(/leetcode\d+/gi)].some((m) => m[0].toLowerCase() !== team)
  )
    return invalid;
  const sources: Source[] = [],
    batch: BatchRow[] = [];
  step(
    accountAction
      ? "공개 신청 글과 팀·역할, 가입 자격 확인"
      : "답글과 반응을 남길 공개 메시지 확인",
  );
  for (const [, , channel, ref] of links) {
    const message = ref ?? channel;
    if (batch.some((r) => r.message === message)) continue;
    const steps: BatchStep[] = [];
    const row: BatchRow = { channel, message, steps };
    batch.push(row);
    try {
      if (accountAction) {
        const account = preview
          ? fixture(channel)
          : await inspectAccount(read, discord(), channel, role);
        row.account = account;
        sources.push({
          title: `${preview ? "모의 자료 · " : ""}${team} 공개 신청 글`,
          url: discordLink(channel, channel),
          simulated: preview,
        });
        if (!account.eligible) {
          row.problem = "가입 자격 미충족";
          continue;
        }
        if (invite && account.member === "none") steps.push({ kind: "invite", state: "available" });
        if (role && !account.hasRole) steps.push({ kind: "role", state: "available" });
      }
      if (wantsReply || wantsReaction) {
        if (wantsReply) steps.push({ kind: "reply", value: texts[0][1], state: "available" });
        if (wantsReaction) steps.push({ kind: "reaction", value: icons[0], state: "available" });
        const now = await inspectMessage(discord(), row);
        row.original = now.original;
        if (!accountAction)
          sources.push({
            title: `${preview ? "모의 자료 · " : ""}Discord 원문`,
            url: discordLink(channel, message),
            simulated: preview,
          });
        for (const s of steps)
          if ((s.kind === "reaction" && now.reacted) || (s.kind === "reply" && now.reply)) {
            s.state = "held";
            s.note = "이미 처리한 작업이에요.";
          }
      }
    } catch {
      row.steps = [];
      row.problem = accountAction
        ? "신청 글·계정 연결 또는 자격과 권한을 확인할 수 없어요."
        : "공개 원문과 게시 권한을 확인해 주세요.";
    }
  }
  for (const row of batch) {
    if (
      row.account &&
      batch.some(
        (other) =>
          other !== row &&
          other.account &&
          (other.account.githubId === row.account?.githubId ||
            other.account.discordId === row.account?.discordId),
      )
    ) {
      row.steps = [];
      row.problem = "계정이 중복돼요. 신청 글을 하나씩 다시 확인해 주세요.";
    }
  }
  const editable = batch.some((row) => row.steps.some((s) => s.state === "available"));
  return {
    text: editable
      ? !accountAction
        ? "대상과 실행할 답글·반응을 선택해 주세요."
        : "신청 글에서 두 계정이 같은 신청자의 것인지 확인하고 실행할 변경을 선택해 주세요."
      : "실행할 변경이 없어요. 대상별 상태를 확인해 주세요.",
    sources,
    issue: {
      batch,
      request: question,
      state: editable ? "draft" : "cancelled",
      revision: crypto.randomUUID(),
      simulated: preview,
      repo: "",
      board: false,
      draftOnly: false,
    },
  };
}
