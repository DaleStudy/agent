import { Button, Tag } from "daleui";
import type { IssueProposal } from "../protocol";
import type { ReviewActions } from "./IssueCard";

export function PullCard({
  issue,
  previous,
  current,
  busy,
  preview,
  onDecision,
  restricted,
  onRevise,
}: ReviewActions & { issue: IssueProposal; previous?: IssueProposal; current: boolean }) {
  const { pull: p, state, repo } = issue;
  if (!p) return null;
  const reviewing = state === "draft" || state === "ready";
  const done = state === "published";
  const title = done
    ? p.followup
      ? "PR 갱신 완료"
      : "PR 생성 완료"
    : state === "cancelled"
      ? "작업 취소"
      : !current
        ? "이전 변경안"
        : state === "draft"
          ? "변경 규모 확인"
          : state === "ready"
            ? "PR 최종안"
            : "반영 확인";
  return (
    <section
      id={current ? "current-issue" : undefined}
      className="issueCard changes"
      tabIndex={-1}
      aria-label={title}
    >
      <div className="issueRow">
        <strong>{title}</strong>
        <Tag tone="neutral">
          파일 {p.files}개 · {p.lines}줄 변경
        </Tag>
        {issue.simulated && <Tag tone="warning">모의 실행</Tag>}
      </div>
      <a
        href={`https://github.com/DaleStudy/${repo}${p.number ? `/pull/${p.number}` : ""}`}
        target="_blank"
        rel="noreferrer"
      >
        DaleStudy/{repo}
        {p.number ? ` #${p.number}` : ""} ↗
      </a>
      <small>
        {p.branch} → {p.base} · 기준 {p.sha.slice(0, 8)}
      </small>
      <div>
        <b>{p.followup ? "추가 커밋" : "PR 제목"}</b>
        <p>{issue.title}</p>
      </div>
      <div>
        <b>{p.followup ? "추가 변경 요약" : "PR 본문"}</b>
        <p className="issueBody">{issue.body}</p>
      </div>
      <details open={current && reviewing}>
        <summary>{p.followup ? "마지막 푸시 이후 변경" : "코드 변경"}</summary>
        <pre className="patch">{p.diff}</pre>
      </details>
      {reviewing &&
        previous?.pull?.branch === p.branch &&
        ["draft", "ready"].includes(previous.state) && (
          <details>
            <summary>수정 전 변경안</summary>
            <b>{previous.title}</b>
            <p className="issueBody">{previous.body}</p>
            <pre className="patch">{previous.pull.diff}</pre>
          </details>
        )}
      <details open={!p.test.passed || (current && reviewing)}>
        <summary>
          <Tag tone={p.test.passed ? "success" : "warning"}>
            {p.test.passed ? "검사 통과" : "검사 실패"}
          </Tag>{" "}
          실행 결과
        </summary>
        <pre className="patch">{p.test.output}</pre>
      </details>
      {state === "draft" && current && (
        <p>파일 10개 또는 변경 500줄을 넘었습니다. 계속 검토해도 푸시되지 않습니다.</p>
      )}
      {current && state === "ready" && (
        <small>
          {preview
            ? "GitHub에 변경을 남기지 않는 모의 실행입니다."
            : p.followup
              ? "승인하면 기존 PR 브랜치에 추가 커밋을 푸시합니다."
              : "승인하면 내 GitHub 계정으로 작업 브랜치를 푸시하고 일반 PR을 엽니다."}
        </small>
      )}
      {issue.problem && <p role="alert">{issue.problem}</p>}
      {issue.simulated && <p>GitHub에는 변경을 남기지 않았어요.</p>}
      {current && !done && state !== "cancelled" && (
        <div className="issueRow">
          {state === "draft" && (
            <Button disabled={busy} onClick={() => onDecision?.("review")}>
              계속 검토
            </Button>
          )}
          {state === "ready" && (
            <Button disabled={busy} onClick={() => onDecision?.("approve")}>
              {preview ? "승인 · 모의 실행" : p.followup ? "승인 후 푸시" : "승인 후 PR 생성"}
            </Button>
          )}
          {!restricted && reviewing && (
            <Button variant="outline" disabled={busy} onClick={onRevise}>
              수정 요청
            </Button>
          )}
          {state === "retry" && (
            <Button disabled={busy} onClick={() => onDecision?.("retry")}>
              다시 시도
            </Button>
          )}
          {state === "publishing" ? (
            <Button disabled={busy} onClick={() => onDecision?.("check")}>
              처리 결과 확인
            </Button>
          ) : (
            <Button
              variant="ghost"
              tone="neutral"
              disabled={busy}
              onClick={() => onDecision?.("cancel")}
            >
              {state === "retry" ? "남은 작업 취소" : "취소"}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
