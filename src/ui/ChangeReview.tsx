import { Button, Tag } from "daleui";
import { useState } from "react";
import {
  type Change,
  type CloseReason,
  closeReasons,
  defaultComment,
  type IssueProposal,
  issueUrl,
  type Patch,
} from "../protocol";
import type { ReviewActions } from "./IssueCard";

const actionName = { edit: "내용 수정", comment: "댓글 작성", close: "닫기", reopen: "다시 열기" };

function Target({ item }: { item: Change }) {
  return (
    <a href={issueUrl(item)} target="_blank" rel="noreferrer">
      DaleStudy/{item.repo} #{item.number} ↗
    </a>
  );
}

function Compare({ label, before, after }: { label: string; before: string; after: string }) {
  if (before === after) return null;
  return (
    <div className="compare">
      <b>{label} 변경 전</b>
      <p>{before || "(비어 있음)"}</p>
      <b>{label} 변경 후</b>
      <p>{after || "(비어 있음)"}</p>
    </div>
  );
}

function Fields({ item, edit }: { item: Change; edit?: (patch: Patch) => void }) {
  const patch = item.patch;
  const [includeComment, setIncludeComment] = useState(patch.kind === "close" && !!patch.comment);
  if (patch.kind === "reopen")
    return <p>닫힘 ({item.reason ? closeReasons[item.reason] : "사유 없음"}) → 열림</p>;
  if (patch.kind === "edit")
    return edit ? (
      <>
        <label>
          제목
          <input
            value={patch.title}
            maxLength={256}
            onChange={(e) => edit({ ...patch, title: e.target.value })}
          />
        </label>
        <label>
          본문
          <textarea
            rows={7}
            value={patch.body}
            onChange={(e) => edit({ ...patch, body: e.target.value })}
          />
        </label>
      </>
    ) : (
      <>
        <Compare label="제목" before={item.title} after={patch.title} />
        <Compare label="본문" before={item.body} after={patch.body} />
      </>
    );
  const close = patch.kind === "close";
  return (
    <>
      {close && (
        <>
          {edit ? (
            <label>
              종료 사유
              <select
                value={patch.reason}
                onChange={(e) => {
                  const reason = e.target.value as CloseReason;
                  edit({
                    kind: "close",
                    reason,
                    comment: includeComment ? defaultComment(reason) : "",
                  });
                }}
              >
                {Object.entries(closeReasons).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <b>열림 → 닫힘 · {closeReasons[patch.reason]}</b>
          )}
          {patch.reason === "DUPLICATE" && (
            <>
              {edit && (
                <label>
                  원본 이슈 번호
                  <input
                    type="number"
                    min="1"
                    value={patch.duplicate ?? ""}
                    onChange={(e) => {
                      const duplicate = Number(e.target.value) || undefined;
                      edit({
                        ...patch,
                        duplicate,
                        comment:
                          patch.comment === defaultComment(patch.reason, patch.duplicate)
                            ? defaultComment(patch.reason, duplicate)
                            : patch.comment,
                      });
                    }}
                  />
                </label>
              )}
              {patch.duplicate && (
                <span>
                  원본 · <Target item={{ ...item, number: patch.duplicate }} />
                </span>
              )}
            </>
          )}
          {edit && (
            <label className="toggle">
              <input
                type="checkbox"
                checked={includeComment}
                onChange={(e) => {
                  setIncludeComment(e.target.checked);
                  edit({
                    ...patch,
                    comment: e.target.checked ? defaultComment(patch.reason, patch.duplicate) : "",
                  });
                }}
              />
              설명 댓글 남기기
            </label>
          )}
        </>
      )}
      {edit && (!close || includeComment) ? (
        <label>
          댓글 전문
          <textarea
            rows={3}
            value={patch.comment}
            onChange={(e) => edit({ ...patch, comment: e.target.value })}
          />
        </label>
      ) : patch.comment ? (
        <div>
          <b>댓글 전문</b>
          <p className="issueBody">{patch.comment}</p>
        </div>
      ) : (
        <span>댓글 없이 닫기</span>
      )}
    </>
  );
}

function invalid(item: Change) {
  const p = item.patch;
  if (p.kind === "edit") return !p.title.trim() || (p.title === item.title && p.body === item.body);
  if (p.kind === "comment") return !p.comment.trim();
  if (p.kind === "close" && p.reason === "DUPLICATE")
    return (
      !p.duplicate ||
      p.duplicate === item.number ||
      p.duplicate < 1 ||
      !Number.isSafeInteger(p.duplicate)
    );
  return false;
}

export function ChangeReview({
  issue,
  current,
  busy,
  preview,
  onDecision,
}: ReviewActions & { issue: IssueProposal; current: boolean }) {
  const [items, setItems] = useState(issue.changes ?? []);
  const draft = issue.state === "draft" && current;
  const ready = issue.state === "ready" && current;
  const selected = items.filter((item) => item.selected);
  const submitted = ["published", "retry", "publishing"].includes(issue.state);
  const done = selected.filter((c) => c.done).length;
  function update(index: number, fields: Partial<Change>) {
    setItems((old) => old.map((item, i) => (index === i ? { ...item, ...fields } : item)));
  }
  const title = draft
    ? "이슈 선택"
    : ready
      ? "이슈 변경 최종안"
      : issue.state === "cancelled"
        ? "작업 종료"
        : submitted
          ? "처리 결과"
          : "이전 변경안";
  return (
    <section
      className="issueCard changes"
      id={current ? "current-issue" : undefined}
      aria-label={title}
      tabIndex={-1}
    >
      <div className="issueRow">
        <strong>{title}</strong>
        <Tag tone="neutral">
          {submitted ? `${done} / ${selected.length}건 완료` : `${selected.length}건 선택`}
        </Tag>
        {issue.simulated && <Tag tone="warning">모의 실행</Tag>}
      </div>
      {items.map((item, index) => {
        if (!draft && !item.selected) return null;
        return (
          <section key={item.node} className="candidate" data-selected={item.selected}>
            <div className="issueRow">
              {draft && (
                <input
                  type="checkbox"
                  aria-label={`${item.repo} #${item.number} 선택`}
                  checked={item.selected}
                  disabled={busy}
                  onChange={(e) => update(index, { selected: e.target.checked })}
                />
              )}
              <Target item={item} />
              <Tag tone="neutral">{actionName[item.patch.kind]}</Tag>
              {item.done && <Tag tone="success">{issue.simulated ? "모의 완료" : "완료"}</Tag>}
            </div>
            <b>{item.title}</b>
            <small>마지막 활동 · {item.updated.slice(0, 10)} UTC</small>
            <p>{item.why}</p>
            {(!draft || item.selected) && (
              <Fields item={item} edit={draft ? (patch) => update(index, { patch }) : undefined} />
            )}
            {draft && item.selected && invalid(item) && (
              <small>변경할 내용이나 올바른 원본 번호를 입력하세요.</small>
            )}
            {item.commented && (
              <a href={item.commented} target="_blank" rel="noreferrer">
                게시한 댓글 보기 ↗
              </a>
            )}
            {item.problem && <p role="alert">{item.problem}</p>}
          </section>
        );
      })}
      {ready && (
        <small>
          {preview
            ? "선택한 변경을 모의 실행합니다."
            : "승인하면 내 GitHub 계정으로 위 변경을 반영합니다."}
        </small>
      )}
      {issue.simulated && <p>GitHub에는 변경을 남기지 않았어요.</p>}
      {issue.state === "cancelled" && <p>남은 변경을 취소했어요.</p>}
      {current && (
        <div className="issueRow">
          {draft && (
            <Button
              disabled={busy || !selected.length || selected.some(invalid)}
              onClick={() =>
                onDecision?.(
                  "review",
                  items.flatMap((c, index) => (c.selected ? [{ index, patch: c.patch }] : [])),
                )
              }
            >
              선택한 {selected.length}건 최종안 확인
            </Button>
          )}
          {ready && (
            <>
              <Button disabled={busy} onClick={() => onDecision?.("approve")}>
                {selected.length}건 승인{preview ? " · 모의 실행" : ""}
              </Button>
              <Button disabled={busy} variant="outline" onClick={() => onDecision?.("revise")}>
                수정 요청
              </Button>
            </>
          )}
          {issue.state === "retry" && (
            <Button disabled={busy} onClick={() => onDecision?.("retry")}>
              미완료 항목만 다시 시도
            </Button>
          )}
          {issue.state === "publishing" && (
            <Button disabled={busy} onClick={() => onDecision?.("check")}>
              처리 결과 확인
            </Button>
          )}
          {(draft || ready || issue.state === "retry") && (
            <Button
              tone="neutral"
              variant="ghost"
              disabled={busy}
              onClick={() => onDecision?.("cancel")}
            >
              {submitted ? "남은 작업 취소" : "취소"}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
