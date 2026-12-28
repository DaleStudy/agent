import { Button, Tag } from "daleui";
import { useState } from "react";
import { type BatchChoice, discordLink, type IssueProposal } from "../protocol";
import type { ReviewActions } from "./IssueCard";

const actions = {
  invite: "GitHub 팀 초대",
  role: "Discord 역할 부여",
  reply: "답글 전송",
  reaction: "반응 추가",
};
const labels = {
  available: "선택 가능",
  excluded: "제외",
  ready: "실행 예정",
  running: "실행 중",
  done: "성공",
  failed: "실패",
  held: "보류",
  unknown: "결과 미확인",
};
const membership = { none: "미가입", active: "이미 가입", pending: "초대 대기" };
export function BatchCard({
  issue,
  current,
  onDecision,
  busy,
  preview,
}: ReviewActions & { issue: IssueProposal; current: boolean }) {
  const rows = issue.batch ?? [];
  const [selection, setSelection] = useState<BatchChoice[]>(() =>
    rows.map((row) => ({
      message: row.message,
      operations: row.steps.filter((s) => s.state === "available").map((s) => s.kind),
    })),
  );
  const selected = selection.filter((c) => c.operations.length);
  const confirmed = rows.every(
    (r, i) => !r.account || !selection[i].operations.length || selection[i].confirmed,
  );
  const state = issue.state;
  const editable = current && !!onDecision;
  const draft = editable && state === "draft";
  const ready = editable && state === "ready";
  const checking = state === "retry" || state === "publishing";
  const simulated = preview || issue.simulated;
  const count = selected.reduce((n, c) => n + c.operations.length, 0);
  const steps = rows.flatMap((r) => r.steps);
  const pending = steps.filter((s) => s.state === "ready").length;
  const title =
    state === "draft"
      ? "변경 선택"
      : state === "ready"
        ? "승인 대기"
        : state === "publishing"
          ? "실행 중"
          : state === "cancelled"
            ? "검토 종료"
            : state === "retry"
              ? "결과 확인 필요"
              : "처리 결과";
  return (
    <section
      className="issueCard changes batch"
      id={current ? "current-issue" : undefined}
      aria-label="대상별 변경 검토"
      tabIndex={-1}
    >
      <div className="issueRow">
        <strong>{!current && ["ready", "draft"].includes(state) ? "이전 검토안" : title}</strong>
        <Tag tone={state === "ready" || checking ? "warning" : "neutral"}>{rows.length}개 대상</Tag>
        {simulated && <Tag tone="neutral">모의 환경 · 실제 변경 없음</Tag>}
      </div>
      {ready && (
        <p>
          검토자 @{issue.reviewer} · 아래 순서로 {pending}건을 실행해요. 15분 안에 승인해 주세요.
        </p>
      )}
      {rows.map((row, i) => {
        const account = row.account;
        const choice = selection[i];
        const update = (v: Partial<BatchChoice>) =>
          setSelection((before) => before.map((c, j) => (i === j ? { ...c, ...v } : c)));
        return (
          <section key={row.message} className="batchTarget">
            <div className="issueRow">
              <b>
                {i + 1}.{" "}
                {account ? `@${account.login} · ${account.team}` : `Discord · ${row.message}`}
              </b>
              {!simulated && (
                <a href={discordLink(row.channel, row.message)} target="_blank" rel="noreferrer">
                  원문 확인 ↗
                </a>
              )}
            </div>
            {account && (
              <>
                <small>
                  Discord ID {account.discordId} · {account.roleName} 역할{" "}
                  {account.hasRole ? "있음" : "없음"}
                </small>
                <small>
                  {membership[account.member]} · {account.eligible ? "자격 충족" : "자격 미충족"}
                </small>
              </>
            )}
            {row.problem && <p>{row.problem}</p>}
            {!row.problem && !row.steps.length && <small>필요한 변경 없음</small>}
            {draft && account && choice.operations.length > 0 && (
              <label>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={!!choice.confirmed}
                  onChange={(e) => update({ confirmed: e.target.checked })}
                />
                두 계정이 같은 신청자의 것임을 확인했어요
              </label>
            )}
            {row.steps.map((step, j) => {
              const active = choice.operations.includes(step.kind);
              const text = `${j + 1}. ${actions[step.kind]}${step.value ? ` · ${step.value}` : ""}`;
              return (
                <div key={step.kind} className="batchStep">
                  {draft && step.state === "available" ? (
                    <label>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={active}
                        onChange={() =>
                          update({
                            operations: active
                              ? choice.operations.filter((k) => k !== step.kind)
                              : [...choice.operations, step.kind],
                          })
                        }
                      />
                      {text}
                    </label>
                  ) : (
                    <div className="issueRow">
                      <span>{text}</span>
                      <Tag
                        tone={
                          step.state === "done"
                            ? "success"
                            : ["unknown", "held", "failed"].includes(step.state)
                              ? "warning"
                              : "neutral"
                        }
                      >
                        {labels[step.state]}
                      </Tag>
                    </div>
                  )}
                  {step.note && <small>{step.note}</small>}
                  {step.by && (
                    <small>
                      승인자 @{step.by}
                      {step.at && ` · ${new Date(step.at).toLocaleString("ko-KR")}`}
                    </small>
                  )}
                  {step.sent && !simulated && (
                    <a href={discordLink(row.channel, step.sent)} target="_blank" rel="noreferrer">
                      결과 확인 ↗
                    </a>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
      {checking && (
        <small>
          {state === "publishing"
            ? "2분 이상 응답이 없으면 원격 상태를 확인해 주세요."
            : "완료한 변경은 반복하지 않아요. 원격 상태 확인 후 남은 작업만 다시 검토할 수 있어요."}
        </small>
      )}
      {editable && (
        <div className="issueRow">
          {draft && (
            <Button
              disabled={busy || !count || !confirmed}
              onClick={() => onDecision("review", selected)}
            >
              선택한 {count}건 검토
            </Button>
          )}
          {ready && (
            <>
              <Button disabled={busy} onClick={() => onDecision("approve")}>
                {simulated ? "승인하고 모의 실행" : "승인하고 실행"}
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => onDecision("revise")}>
                선택 수정
              </Button>
            </>
          )}
          {checking && (
            <Button disabled={busy} onClick={() => onDecision("check")}>
              원격 상태 확인
            </Button>
          )}
          {(draft || ready || state === "retry") && (
            <Button disabled={busy} variant="ghost" onClick={() => onDecision("cancel")}>
              {state === "retry" ? "복구 종료" : "취소"}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
