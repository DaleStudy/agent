import "./operations.css";
import { Button, Card, HStack, Icon, Spinner, Tag, VStack } from "daleui";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { jobs, type Kind, suggestion } from "../community";
import type { Choice, Detail, IssueAction, Session, SessionAction } from "../protocol";
import { Admin } from "./Admin";
import { Answer, Sources, Steps } from "./Answer";
import { Automations } from "./Automations";
import { ChangeReview } from "./ChangeReview";
import { DiscordCard } from "./DiscordCard";
import { IssueCard, type ReviewActions } from "./IssueCard";
import { Alerts, Library, SessionOptions, State } from "./Library";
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

export function Conversation({
  detail,
  retry,
  ...review
}: ReviewActions & { detail: Detail; retry?: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  const latest = detail.messages.at(-1);
  const current = detail.messages.findLast((m) => m.role === "user");
  const steps = detail.history ? (detail.history[current?.id ?? ""] ?? []) : detail.steps;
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
          <Fragment key={message.id}>
            <div className="bubble">
              {message.text}
              {message.files?.map((file) => {
                const path = `/api/sessions/${detail.session.id}/files/${file.id}`;
                return (
                  <a key={file.id} className="attached" download={file.name} href={path}>
                    {file.type.startsWith("image/") && (
                      <img loading="lazy" src={path} alt={file.name} />
                    )}
                    {file.name} ↓
                  </a>
                );
              })}
            </div>
            {message !== current && <Steps steps={detail.history?.[message.id]} />}
          </Fragment>
        ) : (
          <article key={message.id}>
            <HStack gap="8">
              <Mark />
              <strong>Agent</strong>
            </HStack>
            {(!message.issue ||
              ["choose", "missing", "duplicate", "draft", "ready"].includes(
                message.issue.state,
              )) && <Answer text={message.text} sources={message.sources} />}
            <Sources sources={message.sources} />
            {message.issue?.discord ? (
              <DiscordCard issue={message.issue} current={message === latest} {...review} />
            ) : message.issue?.pull ? (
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
                    previous &&
                    !previous.discord &&
                    !previous.pull &&
                    ["ready", "draft"].includes(previous.state)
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
      <Steps steps={steps} />
      {detail.session.status === "running" && (
        <HStack gap="8">
          <Spinner size="sm" label={null} />
          <span>{steps.at(-1) ?? "공개 저장소를 조사하고 있어요."}</span>
        </HStack>
      )}
      {detail.error && (
        <div>
          <p role="alert">{detail.error}</p>
          {steps.length > 0 && <p className="failureStep">마지막 단계 · {steps.at(-1)}</p>}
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
  const [navigation, navigate] = useState(0);
  const [automation, openAutomation] = useState<"catalog" | "history" | Kind>();
  const [admin, setAdmin] = useState(false);
  const logout = useCallback(() => reset(new SignedOut()), [reset]);
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);

  const [id, setId] = useState<string>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [menu, setMenu] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const closeMenu = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menu) return;
    closeMenu.current?.focus();
    function dismissMenu(event: KeyboardEvent) {
      if (event.key === "Escape") setMenu(false);
    }
    window.addEventListener("keydown", dismissMenu);
    return () => {
      window.removeEventListener("keydown", dismissMenu);
      requestAnimationFrame(() => opener.current?.focus());
    };
  }, [menu]);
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
          setId(saved?.id ?? sessions.find((item) => !item.archived)?.id ?? "");
        }
      },
      (error) => {
        if (error instanceof SignedOut || error instanceof SessionUnavailable) reset(error);
        else setLoadError("작업 세션을 불러오지 못했어요.");
      },
      true,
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
  if (admin && overview.admin) return <Admin back={() => setAdmin(false)} logout={logout} />;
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

  const suggested = overview.community && !blocked && !files.length ? suggestion(draft) : undefined;
  function select(next: string) {
    openAutomation(undefined);
    if (next === id) {
      setMenu(false);
      return;
    }
    setFiles([]);
    setId(next);
    history.replaceState(history.state, "", next ? `#${next}` : location.pathname);
    setMenu(false);
    setDraft("");
    setActionError("");
    setLoadError("");
  }

  async function manage(session: string, action: SessionAction, title?: string) {
    setBusy(true);
    setActionError("");
    try {
      await request(`/api/sessions/${session}/manage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, title }),
      });
      if (action === "trash" && session === id) select("");
      else await watcher.current?.refresh();
    } catch (error) {
      if (error instanceof SignedOut || error instanceof SessionUnavailable) reset(error);
      else setActionError(error instanceof Error ? error.message : "작업에 실패했어요.");
    } finally {
      setBusy(false);
    }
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
        await ask(
          session,
          continuation ?? draft.trim(),
          undefined,
          continuation ? undefined : files,
        );
        setFiles([]);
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
            ref={closeMenu}
            aria-label="세션 목록 닫기"
            onClick={() => setMenu(false)}
          >
            <Icon name="x" />
          </button>
        </HStack>
        <Button fullWidth variant="outline" disabled={busy} onClick={() => select("")}>
          <Icon name="plus" />새 작업 세션
        </Button>
        {overview.community && (
          <div className="autoNav">
            <button
              type="button"
              aria-pressed={!!automation}
              disabled={busy}
              onClick={() => {
                navigate((n) => n + 1);
                openAutomation("catalog");
                setMenu(false);
              }}
            >
              자동화
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                navigate((n) => n + 1);
                openAutomation("history");
                setMenu(false);
              }}
            >
              실행 기록
            </button>
          </div>
        )}
        <Library
          sessions={overview.sessions}
          id={automation ? "" : id}
          busy={busy}
          manage={manage}
          select={select}
        />
        <footer>
          <div className="usage">
            <span>실행 {overview.running}/2</span>
            <span title="오늘 조직 사용량 · UTC 기준, 예약 포함">
              {overview.neurons.toLocaleString("ko-KR")} / 10,000 Neurons
            </span>
          </div>
          <progress value={overview.neurons} max="10000" aria-label="오늘 조직 사용량" />
          <details className="account">
            <summary>@{overview.login} · 계정과 설정</summary>
            <small>조직 사용량은 UTC 기준이며 예약을 포함해요.</small>
            <Alerts sessions={overview.sessions} login={overview.login} />
            {overview.admin && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setAdmin(true);
                  setMenu(false);
                }}
              >
                관리자 대시보드
              </Button>
            )}
            <form action="/auth/logout" method="post">
              <Button type="submit" tone="neutral" variant="ghost" size="sm">
                로그아웃
              </Button>
            </form>
          </details>
        </footer>
      </aside>
      <main className="chat">
        <header>
          <button
            type="button"
            className="mobile"
            ref={opener}
            aria-label="세션 목록 열기"
            onClick={() => setMenu(true)}
          >
            <Icon name="menu" />
          </button>
          <h1>
            {automation
              ? "커뮤니티 자동화"
              : (detail?.session.title ?? (loading ? "작업 세션" : "새 작업 세션"))}
          </h1>
          {!automation && detail && <State status={detail.session.status} />}
          {overview.preview && <Tag tone="warning">미리보기 · 모의 실행</Tag>}
          {!automation && detail && (
            <SessionOptions
              key={detail.session.id}
              session={detail.session}
              manage={manage}
              busy={busy}
            />
          )}
        </header>
        {automation ? (
          <Automations
            key={`${automation}-${navigation}`}
            initial={automation}
            preview={overview.preview}
            logout={logout}
            back={() => openAutomation(undefined)}
          />
        ) : (
          <>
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
                  <div className="welcome">
                    <h2>어떤 일을 도와드릴까요?</h2>
                    <p>
                      {overview.discord
                        ? "Discord 대화와 GitHub 저장소를 조사하고, 게시할 내용을 검토하세요."
                        : "저장소를 조사하거나 이슈와 PR을 준비해 보세요."}
                    </p>
                    {overview.discord && (
                      <button
                        type="button"
                        onClick={() => {
                          setDraft(
                            "Discord 디자인시스템 채널의 최근 대화를 요약하고 원문을 알려 줘",
                          );
                          input.current?.focus();
                        }}
                      >
                        Discord에서 최근 논의 확인하기
                      </button>
                    )}
                    {overview.community && (
                      <button type="button" onClick={() => openAutomation("ranking")}>
                        이번 주 블로그 베스트 글 후보 확인하기
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setDraft(example);
                        input.current?.focus();
                      }}
                    >
                      {example}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDraft("커피챗 신청 안내를 개선하는 이슈를 만들어 줘");
                        input.current?.focus();
                      }}
                    >
                      커피챗 신청 안내 개선 이슈 작성
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDraft("6개월 이상 활동이 없는 이슈 중 정리할 후보를 찾아 줘");
                        input.current?.focus();
                      }}
                    >
                      오래된 이슈 정리하기
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="column composer">
              {suggested && (
                <Button variant="ghost" size="sm" onClick={() => openAutomation(suggested)}>
                  {jobs[suggested][0]} 미리보기 열기 →
                </Button>
              )}
              {(loadError || actionError || (!running && limit)) && (
                <p role="alert">{loadError || actionError || limit}</p>
              )}
              <div className="issueRow">
                <input
                  type="file"
                  multiple
                  hidden
                  ref={picker}
                  accept="image/png,image/jpeg,image/webp,.txt,.md,.log,.csv,.json,.yaml,.yml,.ts,.js,.py,.css,.html"
                  onChange={(e) => {
                    const selected = [...files, ...Array.from(e.target.files ?? [])];
                    e.target.value = "";
                    if (
                      selected.length > 4 ||
                      selected.reduce((sum, f) => sum + f.size, 0) > 4194304 ||
                      selected.some((f) => f.size > 2097152)
                    ) {
                      setActionError("파일당 2MB, 최대 4개, 합계 4MB까지 첨부해 주세요.");
                      return;
                    }
                    setFiles(selected);
                    setActionError("");
                  }}
                />
                {files.map((f, index) => (
                  <button
                    key={String(index) + f.name}
                    type="button"
                    disabled={busy}
                    aria-label={`${f.name} 첨부 해제`}
                    onClick={() => setFiles(files.filter((_, i) => i !== index))}
                  >
                    {f.name} ×
                  </button>
                ))}
              </div>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                {!running && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy || blocked || loading}
                    onClick={() => picker.current?.click()}
                  >
                    첨부
                  </Button>
                )}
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
          </>
        )}
      </main>
    </div>
  );
}
