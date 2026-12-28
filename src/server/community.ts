import { z } from "zod";
import { type Applicant, jobs, type Kind, kinds, type Run } from "../community";
import type { Bindings } from "./api";

const team = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const applicant = z.strictObject({
  github: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}$/i),
  discord: z.string().regex(/^\d{15,20}$/),
  team,
  role: team,
});
const id = z.string().regex(/^run:\d{13}:[a-f0-9-]{36}$/);
const schema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("history") }),
  z.strictObject({
    action: z.literal("preview"),
    kind: z.enum(kinds),
    input: applicant.optional(),
  }),
  z.strictObject({ action: z.literal("edit"), id, body: z.string().trim().min(1).max(12000) }),
  z.strictObject({ action: z.enum(["cancel", "approve"]), id }),
]);
const error = (message: string, status: number) => Response.json({ error: message }, { status });
export async function community(request: Request, env: Bindings, actor: string) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (
    !parsed.success ||
    (parsed.data.action === "preview" && (parsed.data.kind === "verify") !== !!parsed.data.input)
  )
    return error("업무와 입력값을 확인해 주세요.", 400);
  const command = parsed.data;
  try {
    if (env.PREVIEW === "true") return await simulate(env.PATCHES, actor, command);
    if (!env.COMMUNITY) return error("자동화 연결을 준비 중이에요.", 503);
    const response = await env.COMMUNITY.fetch("https://community.internal/agent", {
      method: "POST",
      body: JSON.stringify({ actor, command }),
    });
    if (!response.headers.get("content-type")?.includes("application/json")) throw new Error();
    return response;
  } catch {
    return error("연결이 끊겼어요. 다시 실행하기 전에 실행 기록을 확인해 주세요.", 502);
  }
}

const teams = ["leetcode09"];
function examples(kind: Kind, actor: string, input?: Applicant): Run[] {
  const time = Date.now();
  const date = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    dateStyle: "full",
  }).format(time);
  const sample = {
    github: "sample",
    discord: "100000000000000001",
    role: teams[0],
    team: teams[0],
  };
  const text = {
    gratitude: date,
    publish: "이번 주 블로그 스터디에 모두 참여했어요. 다음 글도 포럼에 올려 주세요!",
    ranking:
      "이번 주 베스트 글 후보\n1. 접근성 테스트 자동화 · 17점\n2. 읽기 좋은 코드 리뷰 · 14점\n3. 캐시를 비우기 전에 · 10점",
    daleui:
      "이번 주 개인 업데이트\n민지 · 버튼의 키보드 포커스를 개선했어요.\n진우 · 문서 예시를 추가했어요.",
    praise: "모범 리뷰 · 경계값 테스트를 제안하고 예제로 설명한 리뷰를 소개합니다.",
    verify: "GitHub 팀에 초대하고 Discord 역할을 부여해요.",
    signup: "가입 요청과 Discord 역할을 처리했어요. 초대 메일을 확인해 주세요.",
  };
  const plan: Run = {
    kind,
    actor,
    own: true,
    time,
    expires: time + 900000,
    id: `run:${time}:${crypto.randomUUID()}`,
    status: "ready",
    channel: "예시 채널",
    steps: [],
    body: text[kind],
    reason: kind === "ranking" ? "반응 수 + 댓글 수 × 3 · 멘션 알림 없음" : jobs[kind][3],
  };
  if (kind === "daleui" || kind === "praise")
    plan.starter = `해당 역할에 한 번 알림 · ${jobs[kind][0]}`;
  if (kind === "verify" || kind === "signup") {
    plan.applicant = input ?? sample;
    plan.grant = { slug: plan.applicant.team, roleId: plan.applicant.role };
  }
  return kind === "signup"
    ? [
        { ...plan, post: "1" },
        {
          ...plan,
          id: `run:${time}:${crypto.randomUUID()}`,
          post: "2",
          grant: undefined,
          applicant: undefined,
          reason: "형식 오류 · 답글과 ❌ 반응만 등록",
          body: "신청 제목을 확인해 주세요.",
        },
      ]
    : [plan];
}

async function simulate(bucket: R2Bucket, actor: string, command: z.infer<typeof schema>) {
  const key = `community/${actor}`;
  const old = await bucket.get(key);
  const history = old ? await old.json<Run[]>() : [];
  if (command.action === "history") return Response.json({ teams, runs: history });
  const completed = (plan: Run) =>
    history.find(
      (r) =>
        r.kind === plan.kind &&
        r.status === "done" &&
        r.post === plan.post &&
        r.applicant?.github === plan.applicant?.github &&
        r.applicant?.discord === plan.applicant?.discord &&
        r.applicant?.role === plan.applicant?.role &&
        r.applicant?.team === plan.applicant?.team &&
        (r.kind !== "gratitude" || r.body === plan.body),
    );
  const conflict = () =>
    error("최종안이 바뀌었거나 만료됐어요. 실행 기록을 다시 확인해 주세요.", 409);
  let runs: Run[];
  if (command.action === "preview") {
    runs = examples(command.kind, actor, command.input).map((plan) => {
      const done = completed(plan);
      if (done) return done;
      history.unshift(plan);
      return plan;
    });
  } else {
    const run = history.find((r) => r.id === command.id);
    if (run?.status !== "ready" || run.expires <= Date.now()) return conflict();
    if (command.action === "edit") {
      if (
        ["verify", "signup", "gratitude"].includes(run.kind) ||
        /<@|@everyone|@here/.test(command.body)
      )
        return conflict();
      run.status = "cancelled";
      const edited: Run = {
        ...run,
        body: command.body,
        status: "ready",
        id: `run:${Date.now()}:${crypto.randomUUID()}`,
      };
      history.unshift(edited);
      runs = [edited];
    } else {
      if (command.action === "approve") {
        const done = completed(run);
        if (done) return Response.json({ teams, runs: [done] });
        run.status = "done";
        run.steps = run.grant
          ? ["GitHub 초대 수락 대기", "Discord 역할 부여 모의 완료"]
          : ["모의 실행 완료 · 외부 변경 없음"];
      } else run.status = "cancelled";
      runs = [run];
    }
  }
  const saved = await bucket.put(key, JSON.stringify(history.slice(0, 40)), {
    onlyIf: old ? { etagMatches: old.etag } : { etagDoesNotMatch: "*" },
  });
  return saved ? Response.json({ teams, runs }) : conflict();
}
