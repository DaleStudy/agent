import { getAgentByName } from "agents";
import { type AuthEnv, authenticate, authRoute } from "./auth";
import type { ResearchSession } from "./session";
import { Store } from "./store";

type Resources = {
  DB: D1Database;
  AI: Ai;
  SESSIONS: DurableObjectNamespace<ResearchSession>;
};
export type Bindings = Resources &
  ((AuthEnv & { PREVIEW?: undefined }) | { PREVIEW: "true"; LOGIN: Fetcher });

async function identity(request: Request, env: Bindings) {
  if (env.PREVIEW !== "true") return authenticate(request, env);
  const response = await env.LOGIN.fetch(new URL("/identity", request.url), {
    headers: { Cookie: request.headers.get("cookie") ?? "" },
    redirect: "manual",
  });
  return response.ok ? response.json<{ id: string; login: string }>() : null;
}
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
const error = (status: number, message: string) => json({ error: message }, status);
const notFound = () => error(404, "세션을 찾을 수 없어요.");
export async function api(request: Request, env: Bindings): Promise<Response> {
  const { origin, pathname } = new URL(request.url);
  const post = request.method === "POST";
  const socket = request.headers.get("upgrade")?.toLowerCase() === "websocket";
  if ((post || socket) && request.headers.get("origin") !== origin)
    return error(403, "잘못된 요청입니다.");
  if (pathname.startsWith("/auth/")) {
    if (env.PREVIEW === "true") return env.LOGIN.fetch(request, { redirect: "manual" });
    return authRoute(request, env);
  }
  const user = await identity(request, env);
  if (!user) return error(401, "로그인이 필요합니다.");
  const owner = user.id;
  const store = new Store(env.DB);
  if (pathname === "/api/sessions") {
    if (post) return json(await store.create(owner), 201);
    if (request.method !== "GET") return notFound();
    const [sessions, usage] = await Promise.all([store.list(owner), store.usage(owner)]);
    return json({ login: user.login, sessions, ...usage, preview: env.PREVIEW === "true" });
  }
  const match = pathname.match(/^\/api\/sessions\/([a-f0-9-]{36})(?:\/(ask|stop|events))?$/);
  if (!match) return notFound();
  const [, id, action] = match;
  const session = await store.owned(owner, id);
  if (!session) return notFound();
  const agent = await getAgentByName(env.SESSIONS, id);
  if (request.method === "GET" && !action) {
    const [messages, steps] = await Promise.all([store.messages(id), agent.steps()]);
    return json({
      session,
      messages,
      steps,
      error: session.status === "failed" ? "저장소 조사에 실패했어요. 다시 질문해 주세요." : null,
    });
  }
  if (request.method === "GET" && action === "events" && socket) {
    return agent.fetch(
      new Request("https://agent.internal/events", { headers: { Upgrade: "websocket" } }),
    );
  }
  if (!post) return notFound();
  if (action === "stop") await agent.stop();
  else if (action === "ask") {
    const body = await request.json<{ id?: unknown; text?: unknown }>().catch(() => null);
    if (
      typeof body?.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(body.id) ||
      typeof body.text !== "string" ||
      !body.text.trim() ||
      new TextEncoder().encode(body.text).length > 4000
    )
      return error(400, "질문은 UTF-8 기준 4,000바이트 이내로 입력해 주세요.");
    const result = await agent.ask(owner, body.id, body.text.trim());
    if (result === "limit")
      return error(429, "동시 실행 한도에 도달했거나 오늘 남은 사용량이 부족해요.");
    if (result === "busy") return error(409, "이 세션에서 이미 조사 중이에요.");
  } else return notFound();
  return new Response(null, { status: 202 });
}
