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
  const label = issue.problem
    ? "결과 확인 필요"
    : sent
      ? issue.simulated
        ? "모의 전송 완료"
        : "전송 완료"
      : issue.state === "cancelled"
        ? "취소됨"
        : issue.state === "publishing"
          ? "전송 확인 중"
          : ready
            ? "승인 대기"
            : "이전 문안";
  return (
    <section
      className="issueCard"
      aria-label="Discord 전송 검토"
      id={current ? "current-issue" : undefined}
      tabIndex={-1}
    >
      <div className="issueRow">
        <Tag tone={ready ? "warning" : sent ? "success" : "neutral"}>{label}</Tag>
        <strong>Discord · #{room.name}</strong>
      </div>
      <small>
        {room.reply ? "답글" : "새 메시지"} ·{" "}
        {preview ? "가상 채널 · 실제 전송 없음" : "커뮤니티 봇으로 게시 · 멘션 알림 없음"}
      </small>
      {room.archived && ready && <p>게시하면 보관된 스레드가 다시 열려요.</p>}
      {!preview && (
        <a
          href={discordLink(room.channel, room.sent ?? room.reply)}
          target="_blank"
          rel="noreferrer"
        >
          {room.sent ? "전송한 메시지 확인 ↗" : room.reply ? "원문 확인 ↗" : "대상 채널 확인 ↗"}
        </a>
      )}
      <p className="issueBody">{issue.body}</p>
      {issue.problem && <p role="alert">{issue.problem}</p>}
      {current && issue.state === "publishing" && (
        <>
          <small>
            2분이 지나도 결과가 보이지 않으면 채널에서 게시 여부를 확인한 뒤 종료하세요. 다시 보내지
            않아요.
          </small>
          <Button
            disabled={busy || !onDecision}
            variant="outline"
            onClick={() => onDecision?.("cancel")}
          >
            전송 확인 종료
          </Button>
        </>
      )}
      {ready && (
        <>
          <small>15분 안에 승인해 주세요. 문안을 수정하면 이전 승인은 무효가 돼요.</small>
          <div className="issueRow">
            <Button disabled={busy || !onDecision} onClick={() => onDecision?.("approve")}>
              {preview
                ? "승인하고 모의 전송"
                : room.reply
                  ? "승인하고 답글 보내기"
                  : "승인하고 Discord에 전송"}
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
