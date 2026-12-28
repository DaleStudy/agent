import { afterEach, expect, it, vi } from "vitest";
import {
  attachmentError,
  createAsk,
  quotaMessage,
  SessionUnavailable,
  SignedOut,
  watchSession,
} from "../src/ui/session";

class Socket {
  static connections: Socket[] = [];
  onopen?: () => void;
  onmessage?: () => void;
  onclose?: () => void;
  constructor(readonly url: string) {
    Socket.connections.push(this);
  }
  close() {
    this.onclose?.();
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Socket.connections = [];
});

it("replaces the conversation on a signal and restores missed messages on reconnect", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  let messages = ["question"];
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(path === "/api/sessions" ? { running: 1 } : { messages }),
  );
  const receive = vi.fn();
  const watcher = watchSession("a", receive, vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  const first = Socket.connections[0];
  expect(first.url).toBe("/api/sessions/a/events");
  first.onmessage?.();
  await vi.advanceTimersByTimeAsync(250);
  expect(receive).toHaveBeenLastCalledWith({
    overview: { running: 1 },
    detail: { messages: ["question"] },
  });
  first.close();
  messages = ["question", "answer"];
  await vi.advanceTimersByTimeAsync(2000);
  Socket.connections[1].onopen?.();
  await vi.advanceTimersByTimeAsync(1);
  expect(receive).toHaveBeenLastCalledWith({ overview: { running: 1 }, detail: { messages } });
  const calls = receive.mock.calls.length;
  await vi.advanceTimersByTimeAsync(6000);
  expect(receive.mock.calls.length).toBeGreaterThan(calls);
  watcher.close();
  await vi.advanceTimersByTimeAsync(10000);
  expect(Socket.connections).toHaveLength(2);
});

it("ignores late responses from a previous session", async () => {
  vi.stubGlobal("WebSocket", Socket);
  const receive = vi.fn();
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => Response.json({ running: 0 }));
  vi.stubGlobal("fetch", fetcher);
  const watcher = watchSession("previous", receive, vi.fn());
  watcher.close();
  await vi.advanceTimersByTimeAsync(1);
  expect(receive).not.toHaveBeenCalled();
});

it("does not overwrite a newer snapshot when a slower fetch finishes", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  let resolveLate!: (result: Response) => void;
  const late = new Promise<Response>((resolve) => {
    resolveLate = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi
      .fn(async (path: string) =>
        Response.json(path === "/api/sessions" ? { running: 0 } : { messages: ["answer"] }),
      )
      .mockResolvedValueOnce(Response.json({ running: 1 }))
      .mockReturnValueOnce(late),
  );
  const receive = vi.fn();
  const watcher = watchSession("a", receive, vi.fn());
  await watcher.refresh();
  resolveLate(Response.json({ messages: [] }));
  await vi.advanceTimersByTimeAsync(1);
  expect(receive).toHaveBeenCalledExactlyOnceWith({
    overview: { running: 0 },
    detail: { messages: ["answer"] },
  });
  watcher.close();
});

it("stops listening and polling when access is revoked", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const fetcher = vi.fn(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  const fail = vi.fn();
  const watcher = watchSession("a", vi.fn(), fail);
  await vi.advanceTimersByTimeAsync(10000);
  await watcher.refresh();
  expect(fail).toHaveBeenCalledExactlyOnceWith(expect.any(SignedOut));
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(Socket.connections).toHaveLength(1);
});

it("discards a session that became inaccessible after an account switch", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const fail = vi.fn();
  const receive = vi.fn();
  const fetcher = vi.fn(async (path: string) =>
    path === "/api/sessions"
      ? Response.json({ login: "other" })
      : new Response(null, { status: 404 }),
  );
  vi.stubGlobal("fetch", fetcher);
  const watcher = watchSession("private", receive, fail);
  await vi.advanceTimersByTimeAsync(10000);
  await watcher.refresh();
  expect(receive).not.toHaveBeenCalled();
  expect(fail).toHaveBeenCalledExactlyOnceWith(expect.any(SessionUnavailable));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("reuses the question id after a lost response, then rotates it for a separate task", async () => {
  const ask = createAsk();
  const fetcher = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(ask("a", "question")).rejects.toThrow("offline");
  await ask("a", "question");
  await ask("a", "question");
  const [initial, retry, next] = fetcher.mock.calls.map(([, init]) => JSON.parse(init.body));
  expect(initial.id).toBeTruthy();
  expect(retry).toEqual(initial);
  expect(next.id).not.toEqual(initial.id);
});

it("sends pasted screenshots and text files with the typed question", async () => {
  const screenshot = new File(["image"], "image.png", { type: "image/png" });
  const log = new File(["details"], "error.log");
  const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal("fetch", fetcher);
  expect(attachmentError([screenshot, log])).toBe("");
  await createAsk()("a", "분석해 줘", undefined, [screenshot, log]);
  const form: FormData = fetcher.mock.calls[0][1].body;
  expect(form.get("text")).toBe("분석해 줘");
  expect(form.getAll("files")).toEqual([screenshot, log]);
});

it("validates the total selection and each incoming attachment before submission", () => {
  const image = new File([new Uint8Array(2 * 1024 * 1024)], "image.png", { type: "image/png" });
  const text = new File(["text"], "log.txt");
  expect(attachmentError([image, image])).toBe("");
  expect(attachmentError([image, image, text])).toContain("4MB");
  expect(attachmentError([text, text, text, text, text])).toContain("4개");
  expect(attachmentError([new File([image, "!"], "large.jpg")])).toContain("2MB");
  expect(attachmentError([new File([new Uint8Array(65537)], "large.md")])).toContain("64KB");
  expect(attachmentError([new File(["pdf"], "report.pdf")])).toContain("PNG");
  expect(attachmentError([new File([], "empty.txt")])).toContain("빈 파일");
});

it("requires space for a full reservation", () => {
  expect(quotaMessage(0, 8500)).toBe("");
  expect(quotaMessage(0, 8501)).toContain("1,500 Neurons");
  expect(quotaMessage(2, 0)).toContain("두 작업");
});

it("batches progress signals and cancels queued reads on session switch", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const fetcher = vi.fn(async () => Response.json({ running: 0 }));
  vi.stubGlobal("fetch", fetcher);
  const watcher = watchSession("a", vi.fn(), vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  const socket = Socket.connections[0];
  for (let i = 0; i < 12; i++) socket.onmessage?.();
  await vi.advanceTimersByTimeAsync(500);
  expect(fetcher).toHaveBeenCalledTimes(4);
  socket.onmessage?.();
  watcher.close();
  await vi.advanceTimersByTimeAsync(500);
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it("only notifies users who opt in, once at approval and once at completion", async () => {
  const { notifications } = await import("../src/ui/session");
  const events = vi.fn();
  const update = notifications(events);
  const session = { id: "s", updatedAt: 1, title: "t", status: "running" as const };
  update([session], true);
  update([{ ...session, status: "waiting" }], false);
  update([{ ...session, status: "waiting" }], true);
  expect(events).not.toHaveBeenCalled();
  update([session], true);
  update([{ ...session, status: "waiting" }], true);
  update([{ ...session, status: "waiting" }], true);
  update([{ ...session, status: "completed" }], true);
  expect(events.mock.calls.map((call) => call[1])).toEqual(["waiting", "completed"]);
});
