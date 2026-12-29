import type { BatchChoice, ReleaseChoice } from "../protocol";
import "./operations.css";
import { Button, Card, HStack, Icon, Spinner, Tag, VStack } from "daleui";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { Choice, Detail, IssueAction, Session, SessionAction } from "../protocol";
import { Admin } from "./Admin";
import { Answer, Sources, Steps } from "./Answer";
import { BatchCard } from "./BatchCard";
import { ChangeReview } from "./ChangeReview";
import { DiscordCard } from "./DiscordCard";
import { IssueCard, type ReviewActions } from "./IssueCard";
import { Alerts, Library, SessionOptions, State } from "./Library";
import { DiscordAccount, FactReview } from "./PrivateResearch";
import { PullCard } from "./PullCard";
import {
  attachmentError,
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

function AttachmentPreview({ file }: { file: File }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <img src={src} alt="" /> : null;
}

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
            {message.issue?.facts ? (
              <FactReview issue={message.issue} current={message === latest} {...review} />
            ) : message.issue?.batch ? (
              <BatchCard
                key={message.issue.revision}
                issue={message.issue}
                current={message === latest}
                {...review}
              />
            ) : message.issue?.discord ? (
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
  const [admin, setAdmin] = useState(false);
  const logout = useCallback(() => reset(new SignedOut()), [reset]);
  const [files, setFiles] = useState<File[]>([]);

  const [id, setId] = useState<string>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loadError, setLoadError] = useState("");
  const [restricted, setRestricted] = useState(false);
  const [actionError, setActionError] = useState("");
  useEffect(() => {
    const status = new URLSearchParams(location.search).get("discord");
    if (!status) return;
    if (status !== "linked")
      setActionError(
        status === "cancelled"
          ? "Discord 연결을 취소했어요."
          : "Discord 연결에 실패했어요. 서버 가입 여부와 기존 연결을 확인해 주세요.",
      );
    history.replaceState(history.state, "", location.pathname);
  }, []);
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
        else {
          setSnapshot((old) =>
            old?.detail?.session.restricted ? { overview: old.overview } : old,
          );
          setLoadError("작업 세션을 불러오지 못했어요.");
        }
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
  const privateMode = id ? !!detail?.session.restricted : restricted;
  const running = detail?.session.status === "running";
  const loading = Boolean(id && !detail);
  const limit = quotaMessage(overview.running, overview.neurons);
  const latest = detail?.messages.at(-1);
  const failed =
    detail?.session.status === "failed" && latest?.role === "user" ? latest : undefined;
  const blocked =
    !!latest?.issue &&
    ["publishing", "board", "uncertain", "retry", "duplicate"].includes(latest.issue.state);
  const inputDisabled = detail?.locked || busy || loading || running || blocked;
  const canAsk = !inputDisabled && !!draft.trim() && !limit;

  function attach(incoming: FileList) {
    if (inputDisabled || !incoming.length) return;
    if (privateMode) return setActionError("비공개 조사에는 파일을 첨부할 수 없어요.");
    const selected = [...files, ...incoming];
    const error = attachmentError(selected);
    setActionError(error);
    if (!error) setFiles(selected);
    input.current?.focus();
  }

  function select(next: string) {
    if (next === id) {
      setMenu(false);
      return;
    }
    setFiles([]);
    setRestricted(false);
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

  async function decide(action: IssueAction, choices?: Choice[] | BatchChoice[]) {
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

  async function prepare(choice: ReleaseChoice | { duplicate: true; revision: string }) {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await request(`/api/sessions/${id}/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(choice),
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "다시 조사해 주세요.");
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
        const created = await request<Session>(
          privateMode ? "/api/sessions?private=1" : "/api/sessions",
          { method: "POST" },
        );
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
        <Library sessions={overview.sessions} id={id} busy={busy} manage={manage} select={select} />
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
            <DiscordAccount
              overview={overview}
              refresh={() => {
                void watcher.current?.refresh();
              }}
            />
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
          <h1>{detail?.session.title ?? (loading ? "작업 세션" : "새 작업 세션")}</h1>
          {detail && <State status={detail.session.status} />}
          {overview.preview && (
            <Tag tone="warning">
              {overview.liveDiscord ? "미리보기 · 변경은 모의 실행" : "미리보기 · 모의 실행"}
            </Tag>
          )}
          {detail && (
            <SessionOptions
              key={detail.session.id}
              session={detail.session}
              manage={manage}
              busy={busy}
            />
          )}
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
          ) : detail?.locked ? (
            <div className="center">
              <p role="alert">{detail.error}</p>
            </div>
          ) : detail?.messages.length ? (
            <Conversation
              key={id}
              detail={detail}
              busy={busy}
              preview={overview.preview}
              onDecision={decide}
              restricted={privateMode}
              onPrepare={prepare}
              onRevise={
                privateMode
                  ? undefined
                  : () => {
                      setDraft((text) => text || "수정 요청 — ");
                      input.current?.focus();
                    }
              }
              onContinue={(text) =>
                privateMode && latest?.issue?.revision
                  ? void prepare({ duplicate: true, revision: latest.issue.revision })
                  : void submit(false, text)
              }
              retry={failed && !busy && !limit ? () => void submit(true) : undefined}
            />
          ) : (
            <div className="center">
              <div className="welcome">
                {privateMode ? (
                  <>
                    <h2>어떤 결정을 확인할까요?</h2>
                    <p>채널 이름이나 메시지 링크를 알려 주세요.</p>
                    <button
                      type="button"
                      onClick={() => {
                        setDraft(
                          "운영진 채널에서 확정한 내용을 보고 홈페이지의 스터디 기수와 모집 상태를 최신화해 줘.",
                        );
                        input.current?.focus();
                      }}
                    >
                      운영진 논의로 홈페이지 최신화하기
                    </button>
                  </>
                ) : (
                  <>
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
                  </>
                )}
              </div>
            </div>
          )}
        </div>
        <div className="column composer">
          {!id &&
            overview.canResearch &&
            (overview.discordAccount ? (
              <label className="privateToggle">
                <input
                  type="checkbox"
                  checked={restricted}
                  disabled={busy || !!files.length}
                  onChange={(e) => setRestricted(e.target.checked)}
                />
                비공개 자료 사용
              </label>
            ) : (
              <small>비공개 자료를 조사하려면 ‘계정과 설정’에서 Discord 계정을 연결하세요.</small>
            ))}
          {privateMode && (
            <p className="scopeNote">
              비공개 조사 · 나와 봇이 읽을 수 있는 채널 이름과 관련 메시지를 Workers AI에 전달해요.
              이 세션은 계속 비공개로 유지돼요.
            </p>
          )}
          {(loadError || actionError || (!running && limit)) && (
            <p role="alert">{loadError || actionError || limit}</p>
          )}
          <div className="issueRow attachments" aria-live="polite">
            {files.map((f, index) => (
              <button
                key={String(index) + f.name}
                type="button"
                disabled={busy}
                aria-label={`${f.name} 첨부 해제`}
                onClick={() => {
                  setFiles(files.filter((_, i) => i !== index));
                  setActionError("");
                  input.current?.focus();
                }}
              >
                <AttachmentPreview file={f} />
                <span>{f.name}</span>
                <Icon name="x" size="sm" />
              </button>
            ))}
          </div>
          <form
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("Files")) {
                event.preventDefault();
                event.dataTransfer.dropEffect = inputDisabled ? "none" : "copy";
              }
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              attach(event.dataTransfer.files);
            }}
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
              ref={input}
              disabled={inputDisabled}
              onPaste={(event) => {
                if (!event.clipboardData.files.length) return;
                event.preventDefault();
                attach(event.clipboardData.files);
              }}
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
          <small>{privateMode ? "관리자도 열람 사유와 Discord 권한이 필요해요." : notice}</small>
        </div>
      </main>
    </div>
  );
}
