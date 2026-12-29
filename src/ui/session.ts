import { type Detail, MAX_NEURONS, type Overview, type Session, textFileName } from "../protocol";

export type Snapshot = { overview: Overview; detail?: Detail };
export class SignedOut extends Error {}
export class SessionUnavailable extends Error {}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (res.status === 401 || res.status === 403) throw new SignedOut();
  if (res.status === 404 && path.startsWith("/api/sessions/")) throw new SessionUnavailable();
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? "요청을 처리하지 못했어요.");
  }
  if (res.status === 202) return undefined as T;
  return res.json();
}

export function watchSession(
  id: string | undefined,
  receive: (data: Snapshot) => void,
  fail: (error: unknown) => void,
  includeArchived = false,
) {
  const base = "/api/sessions";
  const path = `${base}/${id}`;
  let current: AbortController | undefined;
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let progress: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  async function refresh() {
    if (closed) return;
    clearTimeout(progress);
    progress = undefined;
    clearTimeout(poll);
    current?.abort();
    current = new AbortController();
    const { signal } = current;
    try {
      const [overview, detail] = await Promise.all([
        request<Overview>(includeArchived ? `${base}?folder=all` : base, { signal }),
        id ? request<Detail>(path, { signal }) : undefined,
      ]);
      if (signal.aborted) return;
      receive({ overview, detail });
      if (overview.running || detail?.session?.status === "running")
        poll = setTimeout(refresh, 5000);
      else if (detail?.session?.restricted) poll = setTimeout(refresh, 30000);
    } catch (error) {
      if (signal.aborted) return;
      fail(error);
      if (error instanceof SignedOut || error instanceof SessionUnavailable) close();
      else poll = setTimeout(refresh, 5000);
    }
  }
  function connect() {
    socket = new WebSocket(`${path}/events`);
    socket.onopen = refresh;
    socket.onmessage = () => {
      if (!closed) progress ??= setTimeout(refresh, 250);
    };
    socket.onclose = () => {
      if (!closed) retry = setTimeout(connect, 1500);
    };
  }
  function close() {
    closed = true;
    current?.abort();
    socket?.close();
    clearTimeout(retry);
    clearTimeout(progress);
    clearTimeout(poll);
  }
  void refresh();
  if (id) connect();
  return { refresh, close };
}

export function attachmentError(files: File[]) {
  if (files.length > 4 || files.reduce((sum, f) => sum + f.size, 0) > 4 * 1024 * 1024)
    return "파일은 최대 4개, 합계 4MB까지 첨부해 주세요.";
  for (const file of files) {
    if (!file.size) return "빈 파일은 첨부할 수 없어요.";
    if (/^image\/(png|jpeg|webp)$/.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name)) {
      if (file.size > 2 * 1024 * 1024) return "이미지는 한 장당 2MB까지 첨부해 주세요.";
    } else {
      if (!textFileName.test(file.name)) return "PNG, JPEG, WebP 또는 텍스트 파일을 첨부해 주세요.";
      if (file.size > 65536) return "텍스트 파일은 하나당 64KB까지 첨부해 주세요.";
    }
  }
  return "";
}

export function createAsk() {
  let pending:
    | { session: string; text: string; retryOf?: string; files?: File[]; id: string }
    | undefined;
  return async (session: string, text: string, retryOf?: string, files?: File[]) => {
    if (
      !pending ||
      pending.session !== session ||
      pending.text !== text ||
      pending.retryOf !== retryOf ||
      pending.files !== files
    )
      pending = { session, text, retryOf, files, id: crypto.randomUUID() };
    const form = new FormData();
    form.set("text", text);
    form.set("id", pending.id);
    for (const file of files ?? []) form.append("files", file);
    await request(
      `/api/sessions/${session}/ask`,
      files?.length
        ? { method: "POST", body: form }
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: pending.id, text, retryOf }),
          },
    );
    pending = undefined;
  };
}

export function quotaMessage(running: number, neurons: number) {
  if (10000 - neurons < MAX_NEURONS)
    return `새 작업에는 ${MAX_NEURONS.toLocaleString("ko-KR")} Neurons가 필요해요. 오늘 조직의 남은 사용량이 부족해요.`;
  return running >= 2 ? "동시에 두 작업까지 실행할 수 있어요." : "";
}

export function notifications(send: (id: string, status: "waiting" | "completed") => void) {
  let prior = new Map<string, Session["status"]>();
  return (sessions: Session[], enabled: boolean) => {
    for (const { id, status } of sessions) {
      const before = prior.get(id);
      if (
        enabled &&
        before &&
        before !== status &&
        (status === "waiting" || status === "completed")
      )
        send(id, status);
    }
    prior = new Map(sessions.map((s) => [s.id, s.status]));
  };
}
