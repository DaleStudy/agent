import { Button, Spinner } from "daleui";
import { useCallback, useEffect, useRef, useState } from "react";
import { jobs, type Kind, kinds, type Results, type Run, statuses, suggestion } from "../community";
import { request, SignedOut } from "./session";

type View = "catalog" | "history" | Kind;
const format = new Intl.DateTimeFormat("ko-KR", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Seoul",
});
function owner(run: Run) {
  return run.actor === "cron"
    ? "예약"
    : run.actor === "discord"
      ? "Discord 명령"
      : run.own
        ? "내 요청"
        : "운영진";
}
function canApprove(run: Run) {
  return run.own && (run.status === "ready" || run.status === "failed") && run.expires > Date.now();
}
function call(data: unknown, signal?: AbortSignal) {
  return request<Results>("/api/community", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
    signal,
  });
}

export function Automations({
  initial,
  preview,
  logout,
  back,
}: {
  initial: View;
  preview: boolean;
  logout: () => void;
  back: () => void;
}) {
  const [view, setView] = useState(initial);
  const [history, setHistory] = useState<Run[]>([]);
  const [teams, setTeams] = useState<string[]>([]);
  const [runs, setRuns] = useState<Run[]>();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const kind = view === "catalog" || view === "history" ? undefined : view;
  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof SignedOut) logout();
      else setError(error instanceof Error ? error.message : "작업 내역을 불러오지 못했어요.");
    },
    [logout],
  );
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const results = await call({ action: "history" }, signal);
    if (signal?.aborted) return;
    setHistory(results.runs);
    setTeams(results.teams);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [refresh, fail]);
  function show(next: View, run?: Run) {
    setView(next);
    setError("");
    setSelected([]);
    setRuns(run ? [run] : undefined);
    panel.current?.scrollTo(0, 0);
    panel.current?.focus();
    if (next === "history") {
      setBusy(true);
      refresh()
        .catch(fail)
        .finally(() => setBusy(false));
    }
  }
  async function perform(payloads: unknown[]) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const results: Run[] = [];
      for (const data of payloads) {
        const result = await call(data);
        results.push(...result.runs);
      }
      setRuns(results);
      setSelected([]);
      await refresh();
    } catch (e) {
      fail(e);
      setRuns(undefined);
    } finally {
      setBusy(false);
    }
  }
  const matches = kinds.filter(
    (k) =>
      jobs[k].join(" ").toLowerCase().includes(query.trim().toLowerCase()) ||
      suggestion(query) === k,
  );
  const batch = kind === "signup" && (runs?.length ?? 0) > 1;
  return (
    <div ref={panel} className="history" tabIndex={-1}>
      <div className="column automation">
        <div className="autoTabs">
          <button
            type="button"
            aria-pressed={view !== "history"}
            onClick={() => show("catalog")}
            disabled={busy}
          >
            업무 7개
          </button>
          <button
            type="button"
            aria-pressed={view === "history"}
            onClick={() => show("history")}
            disabled={busy}
          >
            실행 기록
          </button>
          <button type="button" onClick={back}>
            대화로 돌아가기
          </button>
        </div>
        {view === "catalog" && (
          <>
            <h2>어떤 업무를 확인할까요?</h2>
            <p>모든 일정은 한국 시간입니다. 직접 실행하기 전에 대상과 내용을 검토할 수 있어요.</p>
            <input
              type="search"
              aria-label="업무 검색"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="업무 이름이나 요청으로 검색"
            />
            {matches.map((k) => {
              const [title, schedule, , summary] = jobs[k];
              const latest = history.find((r) => r.kind === k);
              return (
                <button type="button" className="job" key={k} onClick={() => show(k)}>
                  <span>
                    <strong>{title}</strong>
                    <small>{summary}</small>
                  </span>
                  <span>
                    {schedule}
                    {latest && <small>{statuses[latest.status]}</small>}
                  </span>
                </button>
              );
            })}
            {!matches.length && <p>일치하는 업무가 없어요.</p>}
          </>
        )}
        {view === "history" && (
          <>
            <h2>실행 기록</h2>
            <p>최근 미리보기와 실행 결과를 한국 시간으로 표시해요.</p>
            {history.map((run) => (
              <button
                type="button"
                className="job"
                key={run.id}
                onClick={() => show(run.kind, run)}
              >
                <span>
                  <strong>{jobs[run.kind][0]}</strong>
                  <small>
                    {owner(run)} · {format.format(run.time)} {run.applicant?.github}
                  </small>
                </span>
                <span data-state={run.status}>
                  {run.status === "ready" && !canApprove(run) ? "기한 만료" : statuses[run.status]}
                </span>
              </button>
            ))}
            {!busy && !history.length && !error && <p>아직 실행 기록이 없어요.</p>}
          </>
        )}
        {kind && (
          <>
            <small>{jobs[kind][1]} · 한국 시간</small>
            <h2>{jobs[kind][0]}</h2>
            <p>{jobs[kind][3]}</p>
            {!runs && (
              <form
                className="autoForm"
                onSubmit={(event) => {
                  event.preventDefault();
                  const input =
                    kind === "verify"
                      ? Object.fromEntries(new FormData(event.currentTarget))
                      : undefined;
                  void perform([{ action: "preview", kind, input }]);
                }}
              >
                {kind === "verify" && (
                  <>
                    <label>
                      GitHub 사용자 이름
                      <input name="github" required maxLength={39} placeholder="octocat" />
                    </label>
                    <label>
                      Discord 사용자 ID
                      <input
                        name="discord"
                        inputMode="numeric"
                        required
                        pattern="[0-9]{15,20}"
                        placeholder="숫자 15~20자리"
                      />
                    </label>
                    {(["team", "role"] as const).map((key) => (
                      <label key={key}>
                        {key === "team" ? "GitHub 팀" : "Discord 역할"}
                        <select name={key} required>
                          {teams.map((team) => (
                            <option key={team}>{team}</option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </>
                )}
                <div>
                  <Button type="submit" disabled={busy || (kind === "verify" && !teams.length)}>
                    미리보기
                  </Button>
                </div>
                <small>
                  {preview
                    ? "가상 데이터만 사용해요. 실제 계정 정보를 입력하지 마세요."
                    : "외부에 게시하거나 권한을 변경하지 않고 확인해요."}
                </small>
              </form>
            )}
            {runs?.length === 0 && <p role="status">이번에 처리할 대상이 없어요.</p>}
            {runs?.map((run) => (
              <Review
                key={run.id}
                run={run}
                preview={preview}
                busy={busy}
                batch={batch}
                selected={selected.includes(run.id)}
                toggle={() =>
                  setSelected((ids) =>
                    ids.includes(run.id) ? ids.filter((id) => id !== run.id) : [...ids, run.id],
                  )
                }
                act={(action, body) => void perform([{ action, id: run.id, body }])}
              />
            ))}
            {batch && runs?.some(canApprove) && (
              <div className="issueRow">
                <Button
                  disabled={busy || !selected.length}
                  onClick={() => void perform(selected.map((id) => ({ action: "approve", id })))}
                >
                  {selected.length}건 {preview ? "모의 실행" : "승인하고 처리"}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void perform(
                      runs
                        .filter((r) => r.status === "ready" && r.own)
                        .map((r) => ({ action: "cancel", id: r.id })),
                    )
                  }
                >
                  미리보기 취소
                </Button>
              </div>
            )}
            {runs && (
              <Button variant="ghost" disabled={busy} onClick={() => show(kind)}>
                다시 확인
              </Button>
            )}
          </>
        )}
        {busy && (
          <div role="status" className="issueRow">
            <Spinner size="sm" label={null} />
            처리 중이에요…
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  );
}

export function Review({
  run,
  preview,
  busy,
  batch,
  selected,
  toggle,
  act,
}: {
  run: Run;
  preview: boolean;
  busy: boolean;
  batch: boolean;
  selected: boolean;
  toggle: () => void;
  act: (a: "approve" | "cancel" | "edit", body?: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [, , destination, , effect] = jobs[run.kind];
  const ready = canApprove(run);
  const editable = ["ranking", "publish", "daleui", "praise"].includes(run.kind);
  const target = run.applicant;
  const url =
    run.url && /^https:\/\/discord\.com\/channels\/\d+\/\d+(?:\/\d+)?$/.test(run.url)
      ? run.url
      : undefined;
  return (
    <section className="issueCard finalReview" data-state={run.status}>
      <div className="issueRow">
        {batch && ready && (
          <label>
            <input type="checkbox" checked={selected} disabled={busy} onChange={toggle} /> 선택
          </label>
        )}
        <strong>
          {run.status === "ready" && !ready ? "승인 기한 만료" : statuses[run.status]}
        </strong>
        <small>
          {owner(run)} · {format.format(run.time)}
        </small>
      </div>
      <dl>
        <dt>대상</dt>
        <dd>
          {destination} {run.kind !== "verify" && <small>· {run.channel}</small>}
        </dd>
        {target && (
          <>
            <dt>계정</dt>
            <dd>
              @{target.github} · Discord {target.discord}
            </dd>
            <dt>팀과 역할</dt>
            <dd>
              {target.team} · {target.role} {run.grant && <small>({run.grant.roleId})</small>}
            </dd>
          </>
        )}
        {run.post && (
          <>
            <dt>신청 글</dt>
            <dd>
              {run.post} · 답글과 {run.grant ? "✅" : "❌"} 반응
            </dd>
          </>
        )}
        <dt>근거</dt>
        <dd>{run.reason}</dd>
      </dl>
      {run.title && run.title !== run.body && <strong>{run.title}</strong>}
      {run.starter && <p className="issueBody">{run.starter}</p>}
      {draft === undefined ? (
        <p className="issueBody">{run.body}</p>
      ) : (
        <label>
          게시 문안
          <textarea
            maxLength={12000}
            rows={8}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
      )}
      {run.steps.length > 0 && (
        <ul>
          {Array.from(run.steps.entries(), ([i, s]) => (
            <li key={`${i}-${s}`}>{s}</li>
          ))}
        </ul>
      )}
      {url && !preview && (
        <a href={url} target="_blank" rel="noreferrer">
          Discord에서 확인 ↗
        </a>
      )}
      {ready && (
        <>
          <small>
            {preview
              ? "모의 실행 · 외부 변경 없음"
              : `승인 기한 ${format.format(run.expires)} KST · 취소해도 예약은 유지돼요.`}
          </small>
          {!preview && editable && (
            <small>연동 전 게시물은 기록에 없어요. 먼저 대상 채널을 확인해 주세요.</small>
          )}
          {!batch && (
            <div className="issueRow">
              {draft === undefined ? (
                <>
                  <Button disabled={busy} onClick={() => act("approve")}>
                    {preview
                      ? "승인하고 모의 실행"
                      : run.status === "failed"
                        ? "남은 단계 승인하고 재시도"
                        : `승인하고 ${effect}`}
                  </Button>
                  {editable && run.status === "ready" && (
                    <Button variant="outline" disabled={busy} onClick={() => setDraft(run.body)}>
                      수정
                    </Button>
                  )}
                  {run.status === "ready" && (
                    <Button variant="ghost" disabled={busy} onClick={() => act("cancel")}>
                      취소
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <Button disabled={busy || !draft.trim()} onClick={() => act("edit", draft)}>
                    수정본 검토
                  </Button>
                  <Button variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>
                    수정 취소
                  </Button>
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
