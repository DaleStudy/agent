import { Button, Tag } from "daleui";
import { discordLink, type IssueProposal } from "../protocol";
import type { ReviewActions } from "./IssueCard";

export function DiscordCard({
  issue,
  current,
  busy,
  preview,
  onDecision,
  onRevise,
}: ReviewActions & { issue: IssueProposal; current: boolean }) {
  const room = issue.discord;
  if (!room) return null;
  const ready = issue.state === "ready" && current;
  const sent = issue.state === "published";
  const action = room.action;
  const thread = action?.kind === "thread";
  const reaction = action?.kind === "reaction";
  const kind = thread
    ? "공개 스레드 생성"
    : reaction
      ? "반응 추가"
      : room.reply
        ? "답글 전송"
        : "메시지 전송";
  const label = issue.problem
    ? "결과 확인 필요"
    : sent
      ? issue.simulated
        ? "모의 실행 완료"
        : "실행 완료"
      : issue.state === "cancelled"
        ? "취소됨"
        : issue.state === "publishing"
          ? "실행 확인 중"
          : ready
            ? "승인 대기"
            : "이전 검토안";
  const original = action?.original;
  const result =
    room.sent &&
    !preview &&
    !issue.simulated &&
    (thread ? discordLink(room.sent) : discordLink(room.channel, room.sent));
  return (
    <section
      className="issueCard"
      aria-label={`Discord ${kind} 검토`}
      id={current ? "current-issue" : undefined}
      tabIndex={-1}
    >
      <div className="issueRow">
        <Tag tone={ready ? "warning" : sent && !issue.problem ? "success" : "neutral"}>{label}</Tag>
        <strong>Discord · #{room.name}</strong>
      </div>
      <small>
        {kind} ·{" "}
        {preview
          ? "모의 환경 · 실제 변경 없음"
          : reaction
            ? "커뮤니티 봇으로 반응"
            : "커뮤니티 봇으로 게시 · 멘션 알림 없음"}
      </small>
      {room.archived && ready && <p>게시하면 보관된 스레드가 다시 열려요.</p>}
      {original && <p className="issueBody">원문 · {original.content || "텍스트가 없는 메시지"}</p>}
      {!preview && !issue.simulated && (!result || thread) && (
        <a
          href={discordLink(room.channel, original?.id ?? room.reply)}
          target="_blank"
          rel="noreferrer"
        >
          {original || room.reply ? "원문 확인 ↗" : "대상 채널 확인 ↗"}
        </a>
      )}
      {thread && <strong>{action.title}</strong>}
      <p className="issueBody">{reaction ? `추가할 반응 · ${action.emoji}` : issue.body}</p>
      {result && (
        <a href={result} target="_blank" rel="noreferrer">
          {thread
            ? "생성한 스레드 확인 ↗"
            : reaction
              ? "반응을 남긴 메시지 확인 ↗"
              : "전송한 메시지 확인 ↗"}
        </a>
      )}
      {issue.problem && <p role="alert">{issue.problem}</p>}
      {current && issue.state === "publishing" && (
        <>
          <small>
            2분이 지나도 결과가 보이지 않으면 채널에서 실행 여부를 확인한 뒤 종료하세요. 다시
            실행하지 않아요.
          </small>
          <Button
            disabled={busy || !onDecision}
            variant="outline"
            onClick={() => onDecision?.("cancel")}
          >
            실행 확인 종료
          </Button>
        </>
      )}
      {ready && (
        <>
          <small>15분 안에 승인해 주세요. 수정하면 이전 검토안은 무효가 돼요.</small>
          <div className="issueRow">
            <Button disabled={busy || !onDecision} onClick={() => onDecision?.("approve")}>
              {preview ? "승인하고 모의 실행" : `승인하고 ${kind}`}
            </Button>
            <Button variant="outline" disabled={busy || !onRevise} onClick={onRevise}>
              수정 요청
            </Button>
            <Button
              variant="ghost"
              disabled={busy || !onDecision}
              onClick={() => onDecision?.("cancel")}
            >
              취소
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
