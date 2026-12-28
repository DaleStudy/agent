import { type Detail, MAX_NEURONS, type Overview } from "../protocol";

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
        request<Overview>(base, { signal }),
        id ? request<Detail>(path, { signal }) : undefined,
      ]);
      if (signal.aborted) return;
      receive({ overview, detail });
      if (overview.running || detail?.session?.status === "running")
        poll = setTimeout(refresh, 5000);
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

export function createAsk() {
  let pending: { session: string; text: string; retryOf?: string; id: string } | undefined;
  return async (session: string, text: string, retryOf?: string) => {
    if (
      !pending ||
      pending.session !== session ||
      pending.text !== text ||
      pending.retryOf !== retryOf
    )
      pending = { session, text, retryOf, id: crypto.randomUUID() };
    await request(`/api/sessions/${session}/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: pending.id, text }),
    });
    pending = undefined;
  };
}

export function quotaMessage(running: number, neurons: number) {
  if (10000 - neurons < MAX_NEURONS)
    return `새 작업에는 ${MAX_NEURONS.toLocaleString("ko-KR")} Neurons가 필요해요. 오늘 조직의 남은 사용량이 부족해요.`;
  return running >= 2 ? "동시에 두 작업까지 실행할 수 있어요." : "";
}
