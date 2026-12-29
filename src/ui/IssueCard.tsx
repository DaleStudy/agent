import { Button, Tag } from "daleui";
import type { BatchChoice, ReleaseChoice } from "../protocol";
import { type Choice, type IssueAction, type IssueProposal, issueBody } from "../protocol";

export interface ReviewActions {
  restricted?: boolean;
  onPrepare?: (choice: ReleaseChoice) => void;
  preview?: boolean;
  busy?: boolean;
  onDecision?: (action: IssueAction, choices?: Choice[] | BatchChoice[]) => void;
  onRevise?: () => void;
  onContinue?: (text: string) => void;
}

function Proposal({ issue }: { issue: IssueProposal }) {
  return (
    <>
      <strong>{issue.title}</strong>
      <p className="issueBody">{issue.body}</p>
      <small>
        {issue.board ? "커뮤니티 운영 보드 #28 · Backlog" : "전용 보드 사용 · 운영 보드 제외"}
      </small>
    </>
  );
}

export function IssueCard({
  issue,
  previous,
  current,
  busy,
  preview,
  onDecision,
  restricted,
  onRevise,
  onContinue,
}: ReviewActions & { issue: IssueProposal; previous?: IssueProposal; current: boolean }) {
  const { state, repo, result, simulated } = issue;
  const ready = state === "ready";
  const done = state === "published";
  const cancelled = state === "cancelled";
  function label() {
    if (cancelled) return "취소됨";
    if (done) return simulated ? "모의 등록 완료" : "등록 완료";
    if (state === "publishing") return "등록 확인 중";
    if (!current) return "이전 버전";
    if (ready) return "최종안";
    if (state === "draft") return "초안";
    return "확인 필요";
  }
  return (
    <section
      className="issueCard"
      id={current ? "current-issue" : undefined}
      aria-label="이슈 검토"
      tabIndex={-1}
    >
      <div className="issueRow">
        <Tag tone={done ? "success" : ready && current ? "brand" : "neutral"}>{label()}</Tag>
        {repo && <span>DaleStudy/{repo}</span>}
      </div>
      {issue.body && (
        <>
          <Proposal issue={issue} />
          {current && previous?.body && (
            <details>
              <summary>수정 전후 비교</summary>
              <h3>수정 전 · {previous.repo}</h3>
              <Proposal issue={previous} />
              <h3>수정 후 · {repo}</h3>
              <Proposal issue={issue} />
            </details>
          )}
          {issue.marker && (
            <details>
              <summary>GitHub 본문 원문 · {issue.form}</summary>
              <small>중복 등록 확인을 위한 숨김 주석이 포함됩니다.</small>
              <pre>{issueBody(issue)}</pre>
            </details>
          )}
        </>
      )}
      {result && (
        <a
          href={`https://github.com/DaleStudy/${repo}/issues/${result.number}`}
          target="_blank"
          rel="noreferrer"
        >
          GitHub에서 이슈 #{result.number} 보기 ↗
        </a>
      )}
      {simulated && <p>미리보기에서만 실행했어요. GitHub 이슈와 보드는 변경되지 않았어요.</p>}
      {cancelled && <p>GitHub에 변경을 남기지 않았어요.</p>}
      {issue.problem && <p role="alert">{issue.problem}</p>}
      {current && !done && !cancelled && (
        <>
          {ready && (
            <small>
              {preview
                ? "승인하면 이슈 등록을 모의 실행합니다."
                : "승인하면 내 GitHub 계정으로 공개 이슈를 등록합니다."}
            </small>
          )}
          <div className="issueRow">
            {ready && (
              <Button disabled={busy} onClick={() => onDecision?.("approve")}>
                {preview ? "승인하고 모의 등록" : "승인하고 등록"}
              </Button>
            )}
            {state === "duplicate" && (
              <Button disabled={busy} onClick={() => onContinue?.("새 이슈 계속 작성")}>
                계속 작성
              </Button>
            )}
            {state === "draft" && (
              <Button disabled={busy} onClick={() => onContinue?.("등록할 최종안 준비")}>
                등록할 최종안 준비
              </Button>
            )}
            {!restricted && (ready || state === "draft") && (
              <Button disabled={busy} variant="outline" onClick={onRevise}>
                수정 요청
              </Button>
            )}
            {(state === "retry" || state === "board") && (
              <Button disabled={busy} onClick={() => onDecision?.("retry")}>
                {state === "board" ? "보드 등록만 다시 시도" : "다시 시도"}
              </Button>
            )}
            {(state === "uncertain" || state === "publishing") && (
              <Button disabled={busy} onClick={() => onDecision?.("check")}>
                등록 결과 확인
              </Button>
            )}
            {["choose", "draft", "duplicate", "missing", "ready", "retry"].includes(state) && (
              <Button
                disabled={busy}
                tone="neutral"
                variant="ghost"
                onClick={() => onDecision?.("cancel")}
              >
                취소
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
