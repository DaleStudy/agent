import { Button, Tag } from "daleui";
import { useCallback, useEffect, useState } from "react";
import { type Dashboard, type Detail, kinds, type Total } from "../protocol";
import { State } from "./Library";
import { request, SignedOut } from "./session";

function sum(rows: Total[], key: Exclude<keyof Total, "kind" | "repo" | "status" | "month">) {
  return rows.reduce((value, row) => value + row[key], 0);
}
function Summary({ totals }: { totals: Total[] }) {
  const [month, setMonth] = useState("");
  const data = totals.filter((row) => !month || row.month === month);
  const count = sum(data, "count"),
    neurons = sum(data, "neurons");
  const failed = sum(
    data.filter((row) => row.status === "failed"),
    "count",
  );
  const repositories = [...new Set(data.map((row) => row.repo).filter(Boolean))];
  return (
    <>
      <div className="issueRow">
        <h2>사용 현황</h2>
        <select aria-label="집계 기간" value={month} onChange={(e) => setMonth(e.target.value)}>
          <option value="">전체 기간</option>
          {[...new Set(totals.map((t) => t.month))]
            .sort()
            .reverse()
            .map((m) => (
              <option key={m}>{m}</option>
            ))}
        </select>
      </div>
      <div className="figures">
        {[
          ["전체 요청", `${count}건`],
          ["실패", `${failed}건`],
          [
            "중단",
            `${sum(
              data.filter((row) => row.status === "stopped"),
              "count",
            )}건`,
          ],
          ["평균 소요", count ? `${(sum(data, "elapsed") / count / 1000).toFixed(1)}초` : "—"],
          ["Sandbox", `${(sum(data, "sandbox") / 1000).toFixed(1)}초`],
          ["모델 사용량", `${neurons.toLocaleString("ko-KR")} Neurons`],
          ["무료량 적용 전", `$${((neurons * 0.011) / 1000).toFixed(4)}`],
        ].map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <small>
        DeepSeek V4.1 Flash 1214 · 예약량 포함 · 1,000 Neurons당 $0.011로 추정한 금액입니다. 실제
        청구액은 계정의 무료량에 따라 달라집니다.
      </small>
      <div className="breakdown">
        <section>
          <h3>작업 유형</h3>
          {kinds.map((kind) => {
            const n = sum(
              data.filter((row) => row.kind === kind),
              "count",
            );
            return (
              <div className="bar" key={kind}>
                <span>{kind}</span>
                <progress max={count || 1} value={n} />
                <span>{n}</span>
              </div>
            );
          })}
        </section>
        <section>
          <h3>도구별 오류</h3>
          {(
            [
              ["Workers AI", "ai", "aiErrors"],
              ["GitHub 조회", "github", "githubErrors"],
              ["Sandbox 명령", "commands", "commandErrors"],
            ] as const
          ).map(([label, tool, errors]) => {
            const total = sum(data, tool),
              n = sum(data, errors);
            return (
              <p key={tool}>
                {label} · {n} / {total}회 {total ? `(${((100 * n) / total).toFixed(1)}%)` : ""}
              </p>
            );
          })}
          <h3>대상 저장소</h3>
          {repositories.map((repo) => (
            <p key={repo}>
              {repo} ·{" "}
              {sum(
                data.filter((row) => row.repo === repo),
                "count",
              )}
              건
            </p>
          ))}
        </section>
      </div>
    </>
  );
}

export function Admin({ back, logout }: { back: () => void; logout: () => void }) {
  const [data, setData] = useState<Dashboard>();
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState<{ id: string; action: "inspect" | "stop" }>();
  const [detail, setDetail] = useState<Detail>();
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof SignedOut) {
        logout();
        return;
      }
      setError(error instanceof Error ? error.message : "요청을 처리하지 못했어요.");
    },
    [logout],
  );
  const refresh = useCallback(async () => {
    try {
      setData(await request<Dashboard>("/api/admin"));
      setError("");
    } catch (error) {
      fail(error);
    }
  }, [fail]);
  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  useEffect(() => {
    if (!detail?.session.restricted) return;
    const hide = () => setDetail(undefined);
    const timer = setTimeout(hide, 60000);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", hide);
    };
  }, [detail]);
  async function act() {
    if (!target || busy || !reason.trim()) return;
    setBusy(true);
    try {
      const response = await request<Detail>(`/api/admin/${target.id}/${target.action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      setDetail(response);
      setTarget(undefined);
      setReason("");
      await refresh();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="admin">
      <div className="issueRow">
        <Button size="sm" variant="outline" onClick={back}>
          ← 내 작업
        </Button>
        <h1>관리자 대시보드</h1>
        <Button size="sm" variant="ghost" onClick={refresh}>
          새로고침
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {detail ? (
        <article className="auditRead">
          <Button size="sm" onClick={() => setDetail(undefined)}>
            목록으로
          </Button>
          <h2>{detail.session.title}</h2>
          <Tag tone="neutral">읽기 전용 · 열람 기록됨</Tag>
          {detail.messages.map((m) => (
            <section key={m.id}>
              <b>{m.role === "user" ? "요청자" : "Agent"}</b>
              <p>{m.text}</p>
              {m.files?.map((f) => (
                <small key={f.id}>첨부 · {f.name}</small>
              ))}
              {m.issue && (
                <details>
                  <summary>작업 내용</summary>
                  <pre>{JSON.stringify(m.issue, null, 2)}</pre>
                </details>
              )}
            </section>
          ))}
          <h3>작업 내역</h3>
          <ol>
            {detail.steps.map((label, i) => (
              <li key={String(i) + label}>{label}</li>
            ))}
          </ol>
        </article>
      ) : (
        data && (
          <>
            <Summary totals={data.totals} />
            <div className="issueRow">
              <h2>전체 작업 세션</h2>
              <select
                aria-label="세션 상태"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">전체 상태</option>
                <option value="failed">실패</option>
                <option value="waiting">승인 대기</option>
                <option value="running">실행 중</option>
                <option value="stopped">중단</option>
              </select>
            </div>
            {data.sessions
              .filter((s) => !filter || s.status === filter)
              .map((s) => (
                <section className="adminRow" key={s.id}>
                  <div className="issueRow">
                    <State status={s.status} />
                    <span>
                      {s.login && `@${s.login} · `}
                      {s.title}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setTarget({ id: s.id, action: "inspect" });
                        setReason("");
                      }}
                    >
                      열람
                    </Button>
                    {s.status === "running" && (
                      <Button
                        size="sm"
                        tone="danger"
                        onClick={() => {
                          setTarget({ id: s.id, action: "stop" });
                          setReason("");
                        }}
                      >
                        중단
                      </Button>
                    )}
                  </div>
                  {target?.id === s.id && (
                    <form
                      className="issueRow"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void act();
                      }}
                    >
                      <input
                        aria-label="사유"
                        required
                        maxLength={300}
                        placeholder="사유를 입력하세요. 감사 로그에 기록됩니다."
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                      <Button size="sm" type="submit" disabled={busy || !reason.trim()}>
                        {target.action === "inspect" ? "기록 후 열람" : "기록 후 중단"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        type="button"
                        onClick={() => setTarget(undefined)}
                      >
                        취소
                      </Button>
                    </form>
                  )}
                </section>
              ))}
            <h2>최근 감사 기록</h2>
            {data.audit.map((a, index) => (
              <p key={String(index) + a.at}>
                @{a.actor} · {new Date(a.at).toLocaleString("ko-KR")} ·{" "}
                {a.action === "inspect" ? "열람" : "중단"} · {a.target} · {a.reason}
              </p>
            ))}
          </>
        )
      )}
    </main>
  );
}
