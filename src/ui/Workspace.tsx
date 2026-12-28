import { Button, Card, HStack, Icon, Spinner, Tag, VStack } from "daleui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Choice, Detail, IssueAction, Session, Status } from "../protocol";
import { ChangeReview } from "./ChangeReview";
import { IssueCard, type ReviewActions } from "./IssueCard";
import { PullCard } from "./PullCard";
import {
  createAsk,
  quotaMessage,
  request,
  SessionUnavailable,
  SignedOut,
  type Snapshot,
  watchSession,
} from "./session";

const notice = "관리자는 열람 사유를 기록한 뒤 대화와 작업 내역을 볼 수 있어요.";
const example = "커피챗은 어떻게 매칭해?";

function Mark() {
  return (
    <span className="mark">
      <Icon name="sparkles" />
    </span>
  );
}

function Login() {
  return (
    <main className="center login">
      <Card outline>
        <VStack gap="20" padding="32">
          <Mark />
          <h1>DaleStudy Agent</h1>
          <p>
            달레 스터디 운영진 전용 작업 공간이에요.
            <br />
            공개 저장소를 조사하고 이슈를 작성하세요.
          </p>
          <form action="/auth/login" method="get">
            <Button type="submit">
              <Icon name="GitHub" />
              GitHub 계정으로 로그인
            </Button>
          </form>
          <small>{notice}</small>
        </VStack>
      </Card>
    </main>
  );
}

function State({ status }: { status: Status }) {
  const labels = {
    idle: "대기",
    waiting: "승인 대기",
    running: "조사 중",
    completed: "완료",
    stopped: "중단됨",
    failed: "실패",
  };
  const tone = {
    idle: "neutral",
    waiting: "warning",
    running: "brand",
    completed: "success",
    stopped: "neutral",
    failed: "danger",
  } as const;
  return <Tag tone={tone[status]}>{labels[status]}</Tag>;
}

export function Conversation({
  detail,
  retry,
  ...review
}: ReviewActions & { detail: Detail; retry?: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  const latest = detail.messages.at(-1);
  const last = latest && `${latest.id}-${latest.issue?.state}`;
  const previous = detail.messages.slice(0, -1).findLast((m) => m.issue?.body)?.issue;
  useEffect(() => {
    if (!last) return;
    const card = end.current?.parentElement?.querySelector(".changes#current-issue");
    if (card) card.scrollIntoView({ block: "start" });
    else end.current?.scrollIntoView({ block: "nearest" });
  }, [last]);
  return (
    <div className="column thread" role="log" aria-label="대화">
      {detail.messages.map((message) =>
        message.role === "user" ? (
          <p className="bubble" key={message.id}>
            {message.text}
          </p>
        ) : (
          <article key={message.id}>
            <HStack gap="8">
              <Mark />
              <strong>Agent</strong>
            </HStack>
            {(!message.issue ||
              ["choose", "missing", "duplicate", "draft", "ready"].includes(
                message.issue.state,
              )) && <p className="answer">{message.text}</p>}
            {message.sources.length > 0 && (
              <section className="sources">
                <strong>출처</strong>
                {Array.from(message.sources.entries(), ([order, source]) => (
                  <a
                    key={`${order}-${source.url}`}
                    href={source.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span>
                      [{order + 1}] {source.title}
                    </span>
                    <Icon name="externalLink" size="sm" />
                  </a>
                ))}
              </section>
            )}
            {message.issue?.pull ? (
              <PullCard
                issue={message.issue}
                current={message === latest}
                previous={message === latest ? previous : undefined}
                {...review}
              />
            ) : message.issue?.changes ? (
              <ChangeReview
                key={message.issue.revision}
                current={message === latest}
                issue={message.issue}
                {...review}
              />
            ) : (
              message.issue && (
                <IssueCard
                  issue={message.issue}
                  current={message === latest}
                  previous={
                    previous && !previous.pull && ["ready", "draft"].includes(previous.state)
                      ? previous
                      : undefined
                  }
                  {...review}
                />
              )
            )}
          </article>
        ),
      )}
      {detail.steps.length > 0 && (
        <details>
          <summary>작업 내역 · {detail.steps.length}단계</summary>
          <ol>
            {Array.from(detail.steps.entries(), ([ordinal, step]) => (
              <li key={`${ordinal}-${step}`}>{step}</li>
            ))}
          </ol>
        </details>
      )}
      {detail.session.status === "running" && (
        <HStack gap="8">
          <Spinner size="sm" label={null} />
          <span>{detail.steps.at(-1) ?? "공개 저장소를 조사하고 있어요."}</span>
        </HStack>
      )}
      {detail.error && (
        <div>
          <p role="alert">{detail.error}</p>
          <Button variant="outline" onClick={retry} disabled={!retry}>
            다시 시도
          </Button>
        </div>
      )}
      <div ref={end} />
    </div>
  );
}

export function Workspace() {
  const [account, setAccount] = useState<number | null>(0);
  const reset = useCallback((error: SignedOut | SessionUnavailable) => {
    history.replaceState(history.state, "", location.pathname);
    setAccount((current) => (error instanceof SignedOut || current === null ? null : current + 1));
  }, []);
  return account === null ? <Login /> : <SessionPage key={account} reset={reset} />;
}

function SessionPage({ reset }: { reset: (error: SignedOut | SessionUnavailable) => void }) {
  const [ask] = useState(createAsk);

  const [id, setId] = useState<string>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const watcher = useRef<ReturnType<typeof watchSession> | null>(null);

  useEffect(() => {
    const subscription = watchSession(
      id,
      (data) => {
        setSnapshot(data);
        setLoadError("");
        if (id === undefined) {
          const { sessions } = data.overview;
          const saved = sessions.find((item) => item.id === location.hash.slice(1));
          setId(saved?.id ?? sessions[0]?.id ?? "");
        }
      },
      (error) => {
        if (error instanceof SignedOut || error instanceof SessionUnavailable) reset(error);
        else setLoadError("작업 세션을 불러오지 못했어요.");
      },
    );
    watcher.current = subscription;
    window.addEventListener("focus", subscription.refresh);
    return () => {
      window.removeEventListener("focus", subscription.refresh);
      watcher.current = null;
      subscription.close();
    };
  }, [id, reset]);

  if (!snapshot || id === undefined)
    return (
      <main className="center">
        {loadError ? (
          <VStack gap="12">
            <p role="alert">{loadError}</p>
            <Button onClick={() => watcher.current?.refresh()}>다시 시도</Button>
          </VStack>
        ) : (
          <Spinner />
        )}
      </main>
    );

  const { overview } = snapshot;
  const detail = snapshot.detail?.session.id === id ? snapshot.detail : undefined;
  const running = detail?.session.status === "running";
  const loading = Boolean(id && !detail);
  const limit = quotaMessage(overview.running, overview.neurons);
  const latest = detail?.messages.at(-1);
  const failed =
    detail?.session.status === "failed" && latest?.role === "user" ? latest : undefined;
  const blocked =
    !!latest?.issue &&
    ["publishing", "board", "uncertain", "retry", "duplicate"].includes(latest.issue.state);
  const canAsk = !blocked && !!draft.trim() && !busy && !running && !loading && !limit;

  function select(next: string) {
    if (next === id) {
      setMenu(false);
      return;
    }
    setId(next);
    history.replaceState(history.state, "", next ? `#${next}` : location.pathname);
    setMenu(false);
    setDraft("");
    setActionError("");
    setLoadError("");
  }

  async function decide(action: IssueAction, choices?: Choice[]) {
    if (!latest?.issue || busy) return;
    setBusy(true);
    setActionError("");
    try {
      await request(`/api/sessions/${id}/issue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: latest.id,
          action,
          revision: latest.issue.revision,
          choices,
        }),
      });
    } catch (error) {
      if (error instanceof SignedOut || error instanceof SessionUnavailable) {
        reset(error);
        return;
      }
      setActionError(error instanceof Error ? error.message : "등록 결과를 확인해 주세요.");
    } finally {
      await watcher.current?.refresh();
      setBusy(false);
    }
  }

  async function submit(retry = false, continuation?: string) {
    if (
      busy ||
      (limit && continuation) ||
      (!continuation && (retry ? !failed || limit : !running && !canAsk))
    )
      return;
    setBusy(true);
    setActionError("");
    let session = id;
    try {
      if (!session) {
        const created = await request<Session>("/api/sessions", { method: "POST" });
        if (!watcher.current) return;
        session = created.id;
      }
      if (running) await request(`/api/sessions/${session}/stop`, { method: "POST" });
      else if (retry && failed) await ask(session, failed.text, failed.id);
      else {
        await ask(session, continuation ?? draft.trim());
        setDraft("");
      }
    } catch (error) {
      if (!watcher.current) return;
      if (error instanceof SignedOut || error instanceof SessionUnavailable) {
        watcher.current.close();
        reset(error);
        return;
      }
      setActionError(error instanceof Error ? error.message : "요청을 처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
    if (!watcher.current) return;
    if (session !== id && session) {
      history.replaceState(history.state, "", `#${session}`);
      setId(session);
    } else await watcher.current?.refresh();
  }

  return (
    <div className="workspace" data-menu={menu}>
      <aside>
        <HStack gap="8">
          <Mark />
          <strong>DaleStudy Agent</strong>
          <button
            type="button"
            className="mobile"
            aria-label="세션 목록 닫기"
            onClick={() => setMenu(false)}
          >
            <Icon name="x" />
          </button>
        </HStack>
        <Button fullWidth disabled={busy} onClick={() => select("")}>
          <Icon name="plus" />새 작업 세션
        </Button>
        <nav aria-label="작업 세션">
          <h2>내 작업 세션</h2>
          {overview.sessions.length === 0 && <small>아직 작업 세션이 없어요.</small>}
          {overview.sessions.map((item) => (
            <button
              className="session"
              type="button"
              key={item.id}
              disabled={busy}
              aria-current={item.id === id ? "page" : undefined}
              onClick={() => select(item.id)}
            >
              <span>{item.title}</span>
              <State status={item.status} />
            </button>
          ))}
        </nav>
        <footer>
          <HStack justify="between">
            <span>내 작업</span>
            <strong>{overview.running} / 2 실행 중</strong>
          </HStack>
          <HStack justify="between">
            <span>오늘 조직 사용량 (예약 포함)</span>
            <span>UTC</span>
          </HStack>
          <progress value={overview.neurons} max="10000" aria-label="오늘 조직 사용량" />
          <div>{overview.neurons.toLocaleString("ko-KR")} / 10,000 Neurons</div>
          <form action="/auth/logout" method="post">
            <HStack justify="between">
              <strong>@{overview.login}</strong>
              <Button type="submit" tone="neutral" variant="ghost" size="sm">
                로그아웃
              </Button>
            </HStack>
          </form>
        </footer>
      </aside>
      <main className="chat">
        <header>
          <button
            type="button"
            className="mobile"
            aria-label="세션 목록 열기"
            onClick={() => setMenu(true)}
          >
            <Icon name="menu" />
          </button>
          <h1>{detail?.session.title ?? (loading ? "작업 세션" : "새 작업 세션")}</h1>
          {detail && <State status={detail.session.status} />}
          {overview.preview && <Tag tone="warning">미리보기 · 모의 실행</Tag>}
        </header>
        {latest?.issue?.state === "ready" && (
          <div className="reviewJump">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const card = document.getElementById("current-issue");
                card?.focus();
                card?.scrollIntoView({ block: "start" });
              }}
            >
              최종안으로 이동 ↓
            </Button>
          </div>
        )}
        <div className="history">
          {loading ? (
            <div className="center">
              <Spinner />
            </div>
          ) : detail?.messages.length ? (
            <Conversation
              key={id}
              detail={detail}
              busy={busy}
              preview={overview.preview}
              onDecision={decide}
              onRevise={() => {
                setDraft((text) => text || "수정 요청 — ");
                input.current?.focus();
              }}
              onContinue={(text) => void submit(false, text)}
              retry={failed && !busy && !limit ? () => void submit(true) : undefined}
            />
          ) : (
            <div className="center">
              <VStack gap="16">
                <Mark />
                <h2>무엇이 궁금하세요?</h2>
                <p>공개 저장소를 조사하고 이슈를 정리하거나 PR을 준비할 수 있어요.</p>
                <Button
                  variant="outline"
                  onClick={() => {
                    setDraft(example);
                    input.current?.focus();
                  }}
                >
                  <Icon name="messageCircle" />
                  {example}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setDraft("커피챗 신청 안내를 개선하는 이슈를 만들어 줘");
                    input.current?.focus();
                  }}
                >
                  커피챗 신청 안내 개선 이슈 작성
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setDraft("6개월 이상 활동이 없는 이슈 중 정리할 후보를 찾아 줘");
                    input.current?.focus();
                  }}
                >
                  오래된 이슈 정리하기
                </Button>
              </VStack>
            </div>
          )}
        </div>
        <div className="column composer">
          {(loadError || actionError || (!running && limit)) && (
            <p role="alert">{loadError || actionError || limit}</p>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <textarea
              aria-label="질문"
              placeholder={
                blocked ? "위에서 다음 단계를 선택하세요" : "질문이나 작업 요청을 입력하세요"
              }
              rows={2}
              value={draft}
              disabled={busy || loading || running || blocked}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229
                ) {
                  event.preventDefault();
                  if (canAsk) event.currentTarget.form?.requestSubmit();
                }
              }}
            />
            {running ? (
              <Button tone="danger" type="submit" variant="outline" loading={busy}>
                중단
              </Button>
            ) : (
              <Button type="submit" loading={busy} disabled={!canAsk}>
                전송
              </Button>
            )}
          </form>
          <small>{notice}</small>
        </div>
      </main>
    </div>
  );
}
