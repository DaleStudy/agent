import { z } from "zod";
import type { Source } from "../protocol";
import { projectItems } from "./github-project";
import type { Send } from "./github-user";
import { koreaTime } from "./korea-time";
import { TaskError } from "./task-error";

export interface Insight {
  scope: string;
  hits: { source: Source; text: string }[];
}
export interface Access {
  send: Send;
  repos: () => Promise<{ name: string }[]>;
  preview: boolean;
  selected?: (repo: string) => void;
}
const number = z.number().int().positive().max(2147483647);
const repo = z
  .string()
  .regex(/^[\w.-]+$/)
  .refine((v) => v !== "." && v !== "..");
const login = z.string().regex(/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?(?:\[bot\])?$/i);
const activity = z.strictObject({
  repo,
  number: number.optional(),
  author: login.optional(),
  from: z.iso.date().optional(),
  until: z.iso.date().optional(),
  kind: z.enum(["all", "issue", "pr", "comment"]).default("all"),
});
const review = z.strictObject({ repo, number });
const user = z.object({ login: z.string(), type: z.string() });
const item = z.object({
  number,
  title: z.string(),
  user: user.nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  pull_request: z.object({}).optional(),
});
const comment = z.object({
  id: z.number().int().positive(),
  user: user.nullable(),
  created_at: z.string(),
  body: z.string().nullish(),
  issue_url: z.string().optional(),
  pull_request_url: z.string().optional(),
});
const request = z.object({
  event: z.string(),
  requested_reviewer: user.nullish(),
  requested_team: z.object({ slug: z.string() }).nullish(),
});
const assignment = z.object({
  users: z.array(user),
  teams: z.array(z.object({ slug: z.string() })),
});
const submitted = z.object({
  id: z.number().int().positive(),
  user: user.nullable(),
  state: z.string(),
  submitted_at: z.string().nullish(),
});
type User = z.infer<typeof user>;
const isBot = (u: User) => u.type === "Bot" || u.login.endsWith("[bot]");
const display = (u: User | null) =>
  u ? `${u.login}${isBot(u) ? " (봇)" : ""}` : "작성자 확인 불가";
async function list<T>(
  send: Send,
  path: string,
  schema: z.ZodType<T>,
  params: Record<string, string> = {},
) {
  const rows: T[] = [];
  for (let page = 1; page <= 3; page++) {
    const query = new URLSearchParams({ ...params, per_page: "100", page: String(page) });
    const res = await send(`${path}?${query}`);
    if (!res.ok) throw new TaskError("조회 실패");
    const batch = z.array(schema).parse(await res.json());
    rows.push(...batch);
    if (batch.length < 100 && !res.headers.get("Link")?.includes('rel="next"'))
      return { rows, partial: false };
  }
  return { rows, partial: true };
}

async function listActivity(send: Send, q: z.infer<typeof activity>): Promise<Insight> {
  const root = `DaleStudy/${q.repo}`;
  const api = `repos/${root}`;
  const day = 86400000;
  const midnight = (date: string) => Date.parse(`${date}T00:00:00+09:00`);
  const lastDay = q.until ?? koreaTime(Date.now()).slice(0, 10);
  const end = midnight(lastDay) + day;
  const start = q.from ? midnight(q.from) : end - 7 * day;
  if (start >= end) throw new TaskError("시작일과 종료일을 확인해 주세요.");
  const within = (time: string) => Date.parse(time) >= start && Date.parse(time) < end;
  const matches = (n: number, author: User | null) =>
    (!q.number || n === q.number) &&
    (!q.author || author?.login.toLowerCase() === q.author.toLowerCase());
  const entries = new Map<string, Insight["hits"][number] & { time: number }>();
  const add = (path: string, label: string, time: string, author: User | null, text: string) => {
    const url = `https://github.com/${root}/${path}`;
    const date = koreaTime(Date.parse(time)).slice(0, 10);
    entries.set(url, {
      time: Date.parse(time),
      source: { title: `${root} ${label} · ${date}`, url },
      text: `작성자 ${display(author)} · ${text.slice(0, 240)}`,
    });
  };
  const query = { since: new Date(start - 1000).toISOString(), sort: "updated", direction: "desc" };
  const skipped: string[] = [];
  let partial = false;
  if (q.kind !== "comment") {
    try {
      const { rows, partial: more } = await list(send, `${api}/issues`, item, {
        ...query,
        state: "all",
      });
      partial ||= more;
      for (const row of rows) {
        const pr = !!row.pull_request;
        if (
          !matches(row.number, row.user) ||
          (q.kind === "pr" && !pr) ||
          (q.kind === "issue" && pr)
        )
          continue;
        const created = within(row.created_at);
        if (!created && !within(row.updated_at)) continue;
        add(
          `${pr ? "pull" : "issues"}/${row.number}`,
          `${pr ? "PR" : "이슈"} #${row.number} ${created ? "생성" : "변경"}`,
          created ? row.created_at : row.updated_at,
          row.user,
          row.title,
        );
      }
    } catch {
      skipped.push("이슈·PR");
    }
  }
  if (q.kind === "all" || q.kind === "comment") {
    for (const inline of [false, true]) {
      try {
        const path = inline ? "pulls" : "issues";
        const { rows, partial: more } = await list(send, `${api}/${path}/comments`, comment, query);
        partial ||= more;
        for (const row of rows) {
          const target = inline ? row.pull_request_url : row.issue_url;
          const prefix = `https://api.github.com/${api}/${path}/`;
          if (
            !target?.startsWith(prefix) ||
            !/^\d+$/.test(target.slice(prefix.length)) ||
            !within(row.created_at)
          )
            continue;
          const n = Number(target.slice(prefix.length));
          if (!matches(n, row.user)) continue;
          add(
            inline ? `pull/${n}#discussion_r${row.id}` : `issues/${n}#issuecomment-${row.id}`,
            `#${n} ${inline ? "리뷰 댓글" : "댓글"}`,
            row.created_at,
            row.user,
            row.body ?? "",
          );
        }
      } catch {
        skipped.push(inline ? "리뷰 댓글" : "댓글");
      }
    }
  }
  const hits = [...entries.values()].sort((a, b) => b.time - a.time).slice(0, 20);
  const range = [start, end - 1].map((t) => koreaTime(t).slice(0, 10)).join(" ~ ");
  return {
    scope: `${root} 활동 · ${range} (한국 시간) · ${hits.length}건 표시${partial || entries.size > hits.length ? " · 일부만 조회" : ""}${skipped.length ? ` · 확인 불가 ${skipped.join(", ")}` : ""}`,
    hits,
  };
}

async function reviews(send: Send, q: z.infer<typeof review>): Promise<Insight> {
  const root = `DaleStudy/${q.repo}`;
  const api = `repos/${root}/pulls/${q.number}`;
  const url = `https://github.com/${root}/pull/${q.number}`;
  const title = `${root}#${q.number}`;
  const [history, now, results] = await Promise.all([
    list(send, `repos/${root}/issues/${q.number}/timeline`, request).catch(() => null),
    send(`${api}/requested_reviewers`)
      .then(async (res) => (res.ok ? assignment.parse(await res.json()) : null))
      .catch(() => null),
    list(send, `${api}/reviews`, submitted).catch(() => null),
  ]);
  const assigned = new Set<string>();
  let unknown = !history || history.partial || !now;
  for (const event of history?.rows ?? []) {
    if (event.event !== "review_requested") continue;
    if (event.requested_reviewer) assigned.add(display(event.requested_reviewer));
    else if (event.requested_team) assigned.add(`@${event.requested_team.slug}`);
    else unknown = true;
  }
  const waiting = now ? [...now.users.map(display), ...now.teams.map((t) => `@${t.slug}`)] : [];
  for (const login of waiting) assigned.add(login);
  const groups = new Map<string, { name: string; ids: Set<number> }>();
  let missing = !results || results.partial;
  for (const row of results?.rows ?? []) {
    if (row.state === "PENDING") continue;
    if (!row.user || !row.submitted_at) {
      missing = true;
      continue;
    }
    const key = row.user.login.toLowerCase();
    const group = groups.get(key) ?? { name: display(row.user), ids: new Set<number>() };
    group.ids.add(row.id);
    groups.set(key, group);
  }
  const hits = [...groups.values()].slice(0, 30).map(({ name, ids }) => ({
    source: { url: `${url}#pullrequestreview-${[...ids].at(-1)}`, title: `${title} · ${name}` },
    text: `${name} · ${ids.size}회 제출`,
  }));
  if (now || results) hits.push({ source: { url, title }, text: "PR 원문" });
  const incomplete = missing || unknown || groups.size > 30 || assigned.size > 50;
  const scope = [
    title,
    `누적 배정 ${[...assigned].slice(0, 50).join(", ") || (unknown ? "확인 불가" : "없음")}`,
    `현재 요청 ${now ? waiting.slice(0, 50).join(", ") || "없음" : "확인 불가"}`,
    `제출 ${results ? `${groups.size}계정` : "확인 불가"} (반복 제출은 한 계정으로 집계)`,
    incomplete
      ? "일부 내역 확인 불가 · 미참여 여부를 판단할 수 없어요."
      : "팀 배정은 개인 배정과 구분",
  ].join(" · ");
  return { scope, hits };
}

export const insightNames = ["project_items", "list_activity", "review_status"];
export const insightCatalog = [
  "project_items {project,status?,assignee?,priority?,repo?,inactiveDays?} 조직 보드 번호 project는 정수. DaleUI 18, 운영 28. 단일 선택 값과 GitHub 아이디로 필터. inactiveDays는 원문 갱신이 없는 최소 일수.",
  "list_activity {repo,from?,until?,kind?,number?,author?} 공개 이슈·PR 생성/갱신, 일반·리뷰 댓글 작성. 날짜 YYYY-MM-DD 한국 시간 양끝 포함, 기본 7일, kind는 all|issue|pr|comment.",
  "review_status {repo,number} PR 번호 하나의 과거 배정, 현재 요청과 실제 리뷰 제출자. number는 정수.",
].join("\n");
export function githubInsights(access: Access) {
  return async (name: string, args: Record<string, unknown>): Promise<Insight> => {
    if (name === "project_items") return projectItems(access, args);
    const input = (name === "list_activity" ? activity : review).safeParse(args).data;
    if (!input || !insightNames.includes(name))
      throw new TaskError("저장소와 조회 조건을 확인해 주세요.");
    const allowed = (await access.repos()).find(
      (r) => r.name.toLowerCase() === input.repo.toLowerCase(),
    );
    if (!allowed) throw new TaskError("DaleStudy 공개 저장소만 조회할 수 있어요.");
    access.selected?.(allowed.name);
    const q = { ...input, repo: allowed.name };
    return "kind" in q ? listActivity(access.send, q) : reviews(access.send, q);
  };
}
