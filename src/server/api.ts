import { getAgentByName } from "agents";
import { z } from "zod";
import type { IssueProposal } from "../protocol";
import { type AuthEnv, authenticate, authRoute, type Identity, issueToken } from "./auth";
import { community } from "./community";
import { fileKey, type Upload, uploads } from "./files";
import { publish } from "./issue-publish";
import { decideChanges } from "./manage-review";
import { decidePull } from "./pull-publish";
import type { ResearchSession } from "./session";
import { Store } from "./store";

type Resources = {
  DB: D1Database;
  COMMUNITY?: Fetcher;
  AI: Ai;
  PATCHES: R2Bucket;
  SESSIONS: DurableObjectNamespace<ResearchSession>;
};
export type Bindings = Resources &
  ((AuthEnv & { PREVIEW?: undefined }) | { PREVIEW: "true"; LOGIN: Fetcher });

async function identity(request: Request, env: Bindings) {
  const { pathname } = new URL(request.url);
  const role =
    (request.method === "GET" && pathname === "/api/sessions") || pathname.startsWith("/api/admin");
  const catalog = request.method === "POST" && pathname.endsWith("/ask");
  if (env.PREVIEW !== "true") return authenticate(request, env, role, catalog);
  const response = await env.LOGIN.fetch(
    new URL(role ? "/identity?role=1" : catalog ? "/identity?catalog=1" : "/identity", request.url),
    {
      headers: { Cookie: request.headers.get("cookie") ?? "" },
      redirect: "manual",
    },
  );
  return response.ok ? response.json<Identity>() : null;
}
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
const error = (status: number, message: string) => json({ error: message }, status);
const notFound = () => error(404, "세션을 찾을 수 없어요.");
function failureMessage(last?: string) {
  if (last === "GitHub 공개 조회 한도 소진")
    return "GitHub 공개 조회 한도를 다 썼어요. 잠시 후 다시 시도해 주세요.";
  if (last?.startsWith("GitHub 연결 실패") || last?.startsWith("GitHub 조회 실패"))
    return `${last}. 잠시 후 다시 시도해 주세요.`;
  return "작업에 실패했어요. 다시 질문해 주세요.";
}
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
  if (pathname === "/api/community") {
    if (!post) return error(405, "POST 요청만 허용합니다.");
    const response = await community(request, env, owner);
    return new Response(response.body, {
      status: response.status,
      headers: { "content-type": "application/json", "cache-control": "private, no-store" },
    });
  }
  const store = new Store(env.DB);
  if (pathname.startsWith("/api/admin")) {
    if (!user.admin) return error(403, "관리자 권한이 필요합니다.");
    if (pathname === "/api/admin" && request.method === "GET") return json(await store.dashboard());
    const target = pathname.match(/^\/api\/admin\/([a-f0-9-]{36})\/(inspect|stop)$/);
    if (!target || !post) return notFound();
    const input = z
      .object({ reason: z.string().trim().min(1).max(300) })
      .safeParse(await request.json().catch(() => null));
    if (!input.success) return error(400, "사유를 입력해 주세요.");
    const [, id, action] = target;
    const session = await store.inspect(user.login, id, action, input.data.reason);
    if (!session) return notFound();
    const agent = await getAgentByName(env.SESSIONS, id);
    if (action === "stop") {
      await agent.stop();
      return new Response(null, { status: 202 });
    }
    return json({
      session,
      messages: await store.messages(id),
      steps: await agent.steps(),
      error: null,
    });
  }
  if (pathname === "/api/sessions") {
    if (post) return json(await store.create(owner, user.login), 201);
    if (request.method !== "GET") return notFound();
    const params = new URL(request.url).searchParams;
    const folder = z
      .enum(["inbox", "archive", "trash", "all"])
      .safeParse(params.get("folder")).data;
    const [sessions, usage] = await Promise.all([
      store.list(owner, folder, params.get("q")?.trim().slice(0, 120)),
      store.usage(owner),
    ]);
    return json({
      login: user.login,
      admin: user.admin === true,
      sessions,
      ...usage,
      preview: env.PREVIEW === "true",
      community: env.PREVIEW === "true" || !!env.COMMUNITY,
    });
  }
  const file = pathname.match(/^\/api\/sessions\/([a-f0-9-]{36})\/files\/([a-f0-9-]{36})$/);
  if (file && request.method === "GET") {
    if (!(await store.owned(owner, file[1]))) return notFound();
    const object = await env.PATCHES.get(fileKey(file[1], file[2]));
    if (!object) return notFound();
    return new Response(object.body, {
      headers: {
        "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": "inline",
      },
    });
  }
  const match = pathname.match(
    /^\/api\/sessions\/([a-f0-9-]{36})(?:\/(ask|stop|events|issue|manage))?$/,
  );
  if (!match) return notFound();
  const [, id, action] = match;
  if (post && action === "manage") {
    const input = z
      .object({
        action: z.enum(["rename", "archive", "unarchive", "trash", "restore"]),
        title: z.string().trim().min(1).max(100).optional(),
      })
      .safeParse(await request.json().catch(() => null));
    if (!input.success || (input.data.action === "rename" && !input.data.title))
      return error(400, "작업과 제목을 확인해 주세요.");
    if (!(await store.update(owner, id, input.data.action, input.data.title)))
      return error(409, "작업 상태나 복원 기한을 확인해 주세요.");
    return new Response(null, { status: 202 });
  }
  const session = await store.owned(owner, id);
  if (!session) return notFound();
  const agent = await getAgentByName(env.SESSIONS, id);
  if (request.method === "GET" && !action) {
    const [messages, history] = await Promise.all([store.messages(id), agent.historyByJob()]);
    const steps = messages.filter((m) => m.role === "user").flatMap((m) => history[m.id] ?? []);
    return json({
      session,
      messages,
      history,
      steps,
      error: session.status === "failed" ? failureMessage(steps.at(-1)) : null,
    });
  }
  if (request.method === "GET" && action === "events" && socket) {
    return agent.fetch(
      new Request("https://agent.internal/events", { headers: { Upgrade: "websocket" } }),
    );
  }
  if (!post) return notFound();
  if (action === "issue") {
    const decision = await request
      .json<{ message?: unknown; action?: unknown }>()
      .catch(() => null);
    const current = await store.latest(id);
    const issue = current?.issue;
    const conflict = () => error(409, "최신 작업 상태를 확인한 뒤 다시 시도해 주세요.");
    if (!current || !issue || decision?.message !== `${current.id}-reply`) return conflict();
    if (issue.changes || issue.pull) {
      const token = env.PREVIEW === "true" ? null : await issueToken(request, env);
      if (!token && env.PREVIEW !== "true") return error(401, "로그인이 필요합니다.");
      const account = token ? { ...user, token } : null;
      const transition = (from: IssueProposal, to: IssueProposal) =>
        store.transition(id, current.id, from, to);
      const label = issue.pull
        ? await decidePull(
            issue,
            current.updated,
            decision,
            account,
            { bucket: env.PATCHES, session: id },
            transition,
          )
        : await decideChanges(issue, current.updated, decision, account, transition);
      if (!label) return conflict();
      await agent.issueChanged(current.id, label);
      return new Response(null, { status: 202 });
    }
    const change = (next: IssueProposal) => store.transition(id, current.id, issue, next);
    const choice = decision.action;
    if (choice === "cancel") {
      if (
        !["choose", "draft", "duplicate", "missing", "ready", "retry"].includes(issue.state) ||
        !(await change({ ...issue, state: "cancelled", problem: undefined }))
      )
        return conflict();
      await agent.issueChanged(current.id, "이슈 작성 취소");
    } else {
      const allowed =
        (choice === "approve" && issue.state === "ready") ||
        (choice === "retry" && (issue.state === "retry" || issue.state === "board")) ||
        (choice === "check" &&
          (issue.state === "uncertain" ||
            (issue.state === "publishing" && Date.now() - current.updated > 120000)));
      if (!allowed || issue.draftOnly || !issue.title || !issue.body || !issue.marker)
        return conflict();
      const token = env.PREVIEW === "true" ? null : await issueToken(request, env);
      if (!token && env.PREVIEW !== "true") return error(401, "로그인이 필요합니다.");
      const claimed: IssueProposal = { ...issue, state: "publishing", problem: undefined };
      if (!(await change(claimed))) return conflict();
      const result: IssueProposal = token
        ? await publish(issue, { ...user, token })
        : { ...issue, state: "published", simulated: true };
      if (!(await store.transition(id, current.id, claimed, result))) return conflict();
      await agent.issueChanged(
        current.id,
        result.simulated
          ? "모의 등록 완료"
          : result.state === "published"
            ? "이슈 등록 완료"
            : "등록 결과 확인 필요",
      );
    }
  } else if (action === "stop") await agent.stop();
  else if (action === "ask") {
    const body = request.headers.get("content-type")?.startsWith("multipart/form-data")
      ? await uploads(request).catch(() => null)
      : await request.json<{ id?: unknown; text?: unknown; retryOf?: unknown }>().catch(() => null);
    if (!body)
      return error(
        400,
        "PNG, JPEG, WebP 또는 UTF-8 텍스트 파일을 최대 4개, 총 4MB까지 첨부해 주세요.",
      );
    if (
      typeof body?.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(body.id) ||
      typeof body.text !== "string" ||
      !body.text.trim() ||
      new TextEncoder().encode(body.text).length > 4000
    )
      return error(400, "질문은 UTF-8 기준 4,000바이트 이내로 입력해 주세요.");
    const files: Upload[] =
      "files" in body && request.headers.get("content-type")?.startsWith("multipart/form-data")
        ? (body.files as Upload[])
        : [];
    const retryOf =
      "retryOf" in body && typeof body.retryOf === "string" ? body.retryOf : undefined;
    const result = await agent.ask(owner, body.id, body.text.trim(), files, retryOf, user.catalog, {
      origin,
      cookie:
        request.headers
          .get("cookie")
          ?.split(/;\s*/)
          .find((value) => value.startsWith("__Host-session=")) ?? "",
    });
    if (result === "limit")
      return error(429, "동시 실행 한도에 도달했거나 오늘 남은 사용량이 부족해요.");
    if (result === "busy") return error(409, "이 세션에서 이미 조사 중이에요.");
  } else return notFound();
  return new Response(null, { status: 202 });
}
