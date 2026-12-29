import { Button } from "daleui";
import { useEffect, useState } from "react";
import type { Folder, Overview, Session, SessionAction, Status } from "../protocol";
import { notifications, request } from "./session";

export function State({ status }: { status: Status }) {
  const labels = {
    idle: "대기",
    waiting: "승인 대기",
    running: "조사 중",
    completed: "완료",
    stopped: "중단됨",
    failed: "실패",
  };
  return (
    <span className="state" data-state={status}>
      {labels[status]}
    </span>
  );
}

export type Manage = (session: string, action: SessionAction, title?: string) => Promise<void>;

export function Library({
  sessions,
  id,
  busy,
  select,
  manage,
}: {
  sessions: Session[];
  id: string;
  busy: boolean;
  select: (id: string) => void;
  manage: Manage;
}) {
  const [folder, setFolder] = useState<Folder>(
    sessions.find((s) => s.id === id)?.archived ? "archive" : "inbox",
  );
  const [q, setQ] = useState("");
  const [result, setResult] = useState<Session[]>();
  const [failed, setFailed] = useState(false);
  const remote = folder === "trash" || !!q.trim();
  useEffect(() => {
    setResult(undefined);
    setFailed(false);
    if (!remote) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q, folder: folder === "trash" ? folder : "all" });
      request<Overview>(`/api/sessions?${params}`, { signal: controller.signal })
        .then((data) => {
          if (!controller.signal.aborted) setResult(data.sessions);
        })
        .catch(() => {
          if (!controller.signal.aborted) setFailed(true);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [remote, folder, q]);
  const items =
    folder === "trash"
      ? result?.filter((item) => !sessions.some((s) => s.id === item.id))
      : remote
        ? result && sessions.filter((s) => result.some((item) => item.id === s.id))
        : sessions.filter((s) => !!s.archived === (folder === "archive"));
  const rank = (s: Session) => (s.status === "waiting" ? 0 : s.status === "failed" ? 1 : 2);
  return (
    <nav aria-label="작업 세션">
      <div className="folders">
        {(
          [
            ["inbox", "내 작업"],
            ["archive", "보관함"],
            ["trash", "휴지통"],
          ] as const
        ).map(([key, name]) => (
          <button
            type="button"
            aria-pressed={folder === key}
            key={key}
            onClick={() => {
              setFolder(key);
              setQ("");
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {folder !== "trash" ? (
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="제목·본문 검색"
          aria-label="내 세션과 보관함 검색"
          maxLength={120}
        />
      ) : (
        <small>삭제한 세션은 30일 동안 복원할 수 있어요.</small>
      )}
      {q.trim() && <small>내 작업과 보관함 검색 결과</small>}
      {failed ? (
        <small>목록을 불러오지 못했어요.</small>
      ) : !items ? (
        <small>불러오는 중…</small>
      ) : items.length === 0 ? (
        <small>{q ? "검색 결과가 없어요." : "작업 세션이 없어요."}</small>
      ) : null}
      {items
        ?.toSorted((a, b) => rank(a) - rank(b))
        .map((item) =>
          folder === "trash" ? (
            <div className="session" key={item.id}>
              <span title={item.title}>{item.title}</span>
              <Button
                size="sm"
                disabled={busy}
                variant="outline"
                onClick={() => manage(item.id, "restore")}
              >
                복원
              </Button>
            </div>
          ) : (
            <button
              className="session"
              type="button"
              key={item.id}
              title={item.title}
              disabled={busy}
              aria-current={item.id === id ? "page" : undefined}
              onClick={() => select(item.id)}
            >
              <span>
                {item.archived && q ? "[보관] " : ""}
                {item.title}
              </span>
              {item.status === "completed" ? (
                <small title="완료">
                  완료 ·{" "}
                  {new Date(item.updatedAt).toLocaleDateString("ko-KR", {
                    month: "numeric",
                    day: "numeric",
                  })}
                </small>
              ) : (
                <State status={item.status} />
              )}
            </button>
          ),
        )}
    </nav>
  );
}

export function SessionOptions({
  session,
  manage,
  busy,
}: {
  session: Session;
  manage: Manage;
  busy: boolean;
}) {
  const [open, toggle] = useState(false);
  const [title, setTitle] = useState(session.title);
  return (
    <div className="manage">
      <Button
        size="sm"
        variant="ghost"
        tone="neutral"
        aria-expanded={open}
        onClick={() => {
          toggle(!open);
          setTitle(session.title);
        }}
      >
        관리
      </Button>
      {open && (
        <div className="options">
          {!session.restricted && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (title.trim()) {
                  void manage(session.id, "rename", title);
                  toggle(false);
                }
              }}
            >
              <input
                aria-label="세션 제목"
                maxLength={100}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <Button type="submit" size="sm" disabled={busy || !title.trim()}>
                저장
              </Button>
            </form>
          )}
          <div className="issueRow">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                void manage(session.id, session.archived ? "unarchive" : "archive");
                toggle(false);
              }}
            >
              {session.archived ? "보관 해제" : "보관하기"}
            </Button>
            <Button
              size="sm"
              tone="danger"
              variant="ghost"
              disabled={busy || session.status === "running"}
              onClick={() => {
                void manage(session.id, "trash");
                toggle(false);
              }}
            >
              휴지통으로 이동
            </Button>
            <Button variant="ghost" size="sm" onClick={() => toggle(false)}>
              닫기
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Alerts({ sessions, login }: { sessions: Session[]; login: string }) {
  const key = `agent-notify-${login}`;
  const [enabled, setEnabled] = useState(
    () =>
      localStorage.getItem(key) === "yes" &&
      "Notification" in window &&
      Notification.permission === "granted",
  );
  const [error, setError] = useState("");
  const [notify] = useState(() =>
    notifications((id, status) => {
      if (!("Notification" in window) || Notification.permission !== "granted") return;
      try {
        const notice = new Notification(
          status === "waiting" ? "승인을 기다리는 작업이 있어요." : "작업을 마쳤어요.",
          { tag: id },
        );
        notice.onclick = () => {
          window.focus();
          location.hash = id;
          location.reload();
        };
      } catch {
        setError("브라우저에서 알림을 표시할 수 없어요.");
      }
    }),
  );
  useEffect(() => notify(sessions, enabled), [notify, sessions, enabled]);
  async function change() {
    try {
      if (!enabled && (await Notification.requestPermission()) !== "granted") {
        setError("브라우저에서 알림을 허용해 주세요.");
        return;
      }
      localStorage.setItem(key, enabled ? "no" : "yes");
      setError("");
      setEnabled(!enabled);
    } catch {
      setError("알림을 지원하지 않는 브라우저예요.");
    }
  }
  return (
    <div>
      <button className="notify" type="button" aria-pressed={enabled} onClick={change}>
        브라우저 알림 {enabled ? "켜짐" : "꺼짐"}
      </button>
      {error && <small>{error}</small>}
    </div>
  );
}
