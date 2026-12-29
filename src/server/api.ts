import { getAgentByName } from "agents";
import { z } from "zod";
import type { IssueProposal, Release } from "../protocol";
import { accessRemote } from "./access-remote";
import { decideBatch } from "./access-review";
import { type AuthEnv, authenticate, authRoute, type Identity, issueToken } from "./auth";
import { publicRequest, selectFacts } from "./disclosure";
import { Discord, DiscordDenied, postDiscord } from "./discord";
import { ThreadCreated } from "./discord-actions";
import { canLink, discordLinkRoute, enabled, linked } from "./discord-link";
import { loginFor, previewAccount, previewCallback } from "./discord-preview";
import { DiscordScope } from "./discord-scope";
import { fileKey, type Upload, uploads } from "./files";
import { githubAs } from "./github-user";
import { publish } from "./issue-publish";
import { decideChanges } from "./manage-review";
import { decidePull } from "./pull-publish";
import type { ResearchSession } from "./session";
import { Store } from "./store";

type Resources = {
  DB: D1Database;
  DISCORD?: Fetcher;
  DISCORD_READ?: Fetcher;
  DISCORD_CLIENT_ID?: string;
  DISCORD_RESEARCH_CHANNEL?: string;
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
  const catalog =
    request.method === "POST" && (pathname.endsWith("/ask") || pathname.endsWith("/prepare"));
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
  if (env.PREVIEW !== "true" && pathname === "/api/discord/callback") {
    const relay = await previewCallback(request, env.DB);
    if (relay) return relay;
  }
  const user = await identity(request, env);
  if (!user) return error(401, "로그인이 필요합니다.");
  const owner = user.id;
  const store = new Store(env.DB);
  const login = loginFor(request);
  const service = env.PREVIEW === "true" ? env.DISCORD_READ : undefined;
  if (pathname.startsWith("/api/discord/")) {
    if (service) {
      const local = await linked(env.DB, owner);
      const virtual =
        post &&
        pathname === "/api/discord/link" &&
        new URL(request.url).searchParams.has("virtual");
      if (!local && !virtual) return service.fetch(request, { redirect: "manual" });
      if (virtual && (await previewAccount(service, login)).account)
        return error(409, "기존 연결을 해제해 주세요.");
    }
    return discordLinkRoute(request, env, owner);
  }
  const denied = () => error(409, "Discord 계정 연결과 채널 열람 권한을 확인해 주세요.");
  const scopeFor = (id: string) =>
    new DiscordScope(env, id, owner, AbortSignal.timeout(90000), login);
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
    const messages = await store.messages(id);
    const steps = await agent.steps();
    if (session.restricted && !(await scopeFor(id).allowed())) return denied();
    return json({
      session,
      messages,
      steps,
      error: null,
    });
  }
  if (pathname === "/api/sessions") {
    const local = await linked(env.DB, owner);
    const live =
      service && !local ? await previewAccount(service, login).catch(() => null) : undefined;
    const account = local ?? live?.account;
    const canResearch = service && !local ? !!live?.canResearch : enabled(env);
    if (post) {
      const restricted = new URL(request.url).searchParams.has("private");
      if (restricted && (!account || !canResearch)) return denied();
      return json(
        await store.create(
          owner,
          user.login,
          restricted && account ? (live ? "live:" : "") + account.version : undefined,
        ),
        201,
      );
    }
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
      canLink: canLink(env),
      canResearch,
      liveDiscord: !!service,
      liveLink: !!live?.canLink,
      discordAccount: env.PREVIEW === "true" ? account?.member.split(":")[0] : account?.member,
      login: user.login,
      admin: user.admin === true,
      sessions,
      ...usage,
      preview: env.PREVIEW === "true",
      discord: env.PREVIEW === "true" || !!env.DISCORD,
    });
  }
  const file = pathname.match(/^\/api\/sessions\/([a-f0-9-]{36})\/files\/([a-f0-9-]{36})$/);
  if (file && request.method === "GET") {
    const session = await store.owned(owner, file[1]);
    if (!session || session.restricted) return notFound();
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
    /^\/api\/sessions\/([a-f0-9-]{36})(?:\/(ask|stop|events|issue|manage|prepare))?$/,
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
  const scope = session.restricted ? scopeFor(id) : undefined;
  if (request.method === "GET" && !action) {
    const [messages, history] = await Promise.all([store.messages(id), agent.historyByJob()]);
    if (scope && !(await scope.allowed())) {
      if (session.status === "running") await agent.stop();
      return json({
        session,
        messages: [],
        steps: [],
        locked: true,
        error: "Discord 열람 권한을 확인할 수 없어 내용을 숨겼어요.",
      });
    }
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
  if (scope && action !== "stop" && !(await scope.allowed())) return denied();
  if (action === "issue") {
    const decision = await request
      .json<{ message?: unknown; action?: unknown; revision?: unknown }>()
      .catch(() => null);
    const current = await store.latest(id);
    const issue = current?.issue;
    const conflict = () => error(409, "최신 작업 상태를 확인한 뒤 다시 시도해 주세요.");
    if (!current || !issue || decision?.message !== `${current.id}-reply`) return conflict();
    if (
      scope &&
      (issue.batch ||
        issue.discord ||
        issue.changes ||
        !issue.revision ||
        decision.revision !== issue.revision ||
        (decision.action !== "cancel" && (issue.facts || Date.now() - current.updated > 900000)))
    )
      return conflict();
    const beforeWrite = scope
      ? async () => Date.now() - current.updated <= 900000 && (await scope.allowed())
      : undefined;
    if (issue.batch) {
      const preview = env.PREVIEW === "true";
      if (issue.simulated !== preview) return conflict();
      const signal = AbortSignal.timeout(90000);
      const token = env.PREVIEW === "true" ? null : await issueToken(request, env);
      const remote = accessRemote(
        preview,
        token
          ? githubAs({ token }, signal)
          : async () => {
              throw new Error();
            },
        () => new Discord({ preview, token: env.DISCORD }, signal),
      );
      const accepted = await decideBatch(
        issue,
        current.updated,
        decision,
        user.login,
        remote,
        (from, to) => store.transition(id, current.id, from, to),
      );
      if (!accepted) return conflict();
      await agent.issueChanged(
        current.id,
        preview ? "모의 변경 상태 저장" : "대상별 변경 상태 저장",
      );
      return new Response(null, { status: 202 });
    }
    if (issue.discord) {
      const input = z
        .strictObject({
          message: z.string(),
          revision: z.uuid(),
          action: z.enum(["approve", "cancel"]),
        })
        .safeParse(decision);
      if (
        !input.success ||
        !["ready", "publishing"].includes(issue.state) ||
        issue.revision !== input.data.revision ||
        !issue.body ||
        issue.draftOnly
      )
        return conflict();
      const cancel = input.data.action === "cancel";
      if (issue.state === "publishing") {
        if (!cancel || Date.now() - current.updated < 120000) return conflict();
        if (
          !(await store.transition(id, current.id, issue, {
            ...issue,
            state: "cancelled",
            problem: "전송 확인을 종료했어요. 실제 게시 여부는 채널에서 확인해 주세요.",
          }))
        )
          return conflict();
        await agent.issueChanged(current.id, "Discord 실행 확인 종료");
        return new Response(null, { status: 202 });
      }
      const simulated = env.PREVIEW === "true";
      if (!cancel && (Date.now() - current.updated > 900000 || (!simulated && !env.DISCORD)))
        return error(409, "승인 기한 또는 Discord 연결을 확인한 뒤 새 검토안을 요청해 주세요.");
      const claim: IssueProposal = { ...issue, state: cancel ? "cancelled" : "publishing" };
      if (!(await store.transition(id, current.id, issue, claim))) return conflict();
      if (cancel) {
        await agent.issueChanged(current.id, "Discord 실행 취소");
        return new Response(null, { status: 202 });
      }
      let result: IssueProposal;
      try {
        const sent = simulated ? undefined : await postDiscord(issue, env.DISCORD as Fetcher);
        result = { ...claim, state: "published", simulated, discord: { ...issue.discord, sent } };
      } catch (err) {
        result =
          err instanceof ThreadCreated
            ? {
                ...claim,
                state: "published",
                discord: { ...issue.discord, sent: err.id },
                problem: err.message,
              }
            : {
                ...claim,
                state: "cancelled",
                problem:
                  err instanceof DiscordDenied
                    ? err.message || "Discord에서 요청을 거절했어요. 대상과 권한을 확인해 주세요."
                    : "전송 결과를 알 수 없어요. 채널에서 먼저 확인해 주세요. 자동 재전송하지 않아요.",
              };
      }
      if (!(await store.transition(id, current.id, claim, result))) return conflict();
      await agent.issueChanged(
        current.id,
        result.problem
          ? "Discord 실행 결과 확인 필요"
          : simulated
            ? "Discord 모의 실행 완료"
            : "Discord 실행 완료",
      );
      return new Response(null, { status: 202 });
    }
    if (issue.changes || issue.pull) {
      const token = env.PREVIEW === "true" ? null : await issueToken(request, env);
      if (!token && env.PREVIEW !== "true") return error(401, "로그인이 필요합니다.");
      const account = token ? { ...user, token, beforeWrite } : null;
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
        ? await publish(issue, { ...user, token, beforeWrite })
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
  else if (action === "ask" || action === "prepare") {
    let release: Release | undefined;
    if (action === "prepare") {
      if (!scope) return notFound();
      const current = await store.latest(id);
      const input = await request.json().catch(() => null);
      if (!current?.issue || Date.now() - current.updated > 900000)
        return error(409, "검토 시간이 지났어요. 다시 조사해 주세요.");
      const { issue } = current;
      const continued = z
        .strictObject({ revision: z.uuid(), duplicate: z.literal(true) })
        .safeParse(input).data;
      release =
        continued &&
        issue.revision === continued.revision &&
        issue.state === "duplicate" &&
        issue.discordSummary
          ? {
              kind: "issue",
              repo: issue.repo,
              facts: issue.discordSummary.split("\n"),
              revision: continued.revision,
              duplicate: true,
            }
          : selectFacts(issue, input);
      if (
        !release ||
        !user.catalog?.some(
          (r) =>
            r.private === false &&
            r.owner.login === "DaleStudy" &&
            !r.archived &&
            r.name.toLowerCase() === release?.repo.toLowerCase(),
        )
      )
        return error(409, "선택한 사실과 DaleStudy 공개 저장소를 확인해 주세요.");
    }
    const body = release
      ? { id: crypto.randomUUID(), text: publicRequest(release) }
      : request.headers.get("content-type")?.startsWith("multipart/form-data")
        ? await uploads(request).catch(() => null)
        : await request
            .json<{ id?: unknown; text?: unknown; retryOf?: unknown }>()
            .catch(() => null);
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
    if (scope && files.length) return error(400, "비공개 조사에는 파일을 첨부할 수 없어요.");
    const retryOf =
      "retryOf" in body && typeof body.retryOf === "string" ? body.retryOf : undefined;
    const result = await agent.ask(
      owner,
      body.id,
      body.text.trim(),
      files,
      retryOf,
      user.catalog,
      login,
      release,
    );
    if (result === "limit")
      return error(429, "동시 실행 한도에 도달했거나 오늘 남은 사용량이 부족해요.");
    if (result === "busy") return error(409, "이 세션에서 이미 조사 중이에요.");
  } else return notFound();
  return new Response(null, { status: 202 });
}
