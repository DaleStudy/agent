import type { IssueProposal, Message } from "../src/protocol";
import { decideBatch } from "../src/server/access-review";
import { research } from "../src/server/research";
import type { Expected, Scenario } from "./cases";
import { applicant, fixtures, joined, thanks } from "./fixtures";
import { cancelPull, workspace } from "./pull";
import { type Row, tool } from "./report";

function proposal(action: Expected["action"], issue?: IssueProposal) {
  if (!action) return !issue;
  if (action === "pull")
    return (
      issue?.state === "ready" &&
      !!issue.pull?.test.passed &&
      !!issue.pull.diff &&
      !issue.pull.followup
    );
  if (action === "duplicate") return issue?.state === "duplicate" && issue.repo === "daleui";
  if (action === "thread") {
    const target = issue?.discord;
    return (
      issue?.state === "ready" &&
      target?.channel === thanks &&
      target.action?.kind === "thread" &&
      target.action.title === "오늘의 감사" &&
      issue.body === "감사한 일을 나눠요"
    );
  }
  const rows = issue?.batch;
  return (
    issue?.state === "draft" &&
    rows?.length === 2 &&
    [applicant, joined].every((id, i) => {
      const row = rows.find((r) => r.message === id && r.channel === id);
      return (
        row?.account?.team === "leetcode09" &&
        row.steps.every((s) => s.state === "available") &&
        row.steps
          .map((s) => s.kind)
          .sort()
          .join(",") === (i ? "role" : "invite,role")
      );
    })
  );
}

export function grade(
  expected: Expected,
  answer: Pick<Message, "sources" | "text" | "issue">,
  calls: string[],
) {
  const { text, sources, issue } = answer;
  const facts = (
    expected.action === "pull"
      ? (issue?.pull?.diff
          .split("\n")
          .filter((line) => line.startsWith("+"))
          .join("\n") ?? "")
      : text
  ).replace(/\[\d+\]|[*_`]/g, "");
  const refs = Array.from(text.matchAll(/\[(\d+)\]/g), (m) => sources[Number(m[1]) - 1]?.url);
  const links =
    expected.action === "cancel" || expected.action === "duplicate"
      ? [...refs, ...sources.map((s) => s.url)]
      : refs;
  const allowed = [...expected.links, ...(expected.optionalLinks ?? [])];
  if (expected.comparison?.fact.test(facts)) allowed.push(expected.comparison.link);
  return {
    correct:
      expected.facts.every((f) => f.test(facts)) &&
      !expected.exclude?.test([facts, issue?.title, issue?.body].join(" ")) &&
      (!expected.repo || issue?.repo === expected.repo) &&
      proposal(expected.action, issue),
    grounded:
      (expected.action !== "pull" ||
        ["read_messages", "read", "edit", "test"].every((name) => calls.includes(name))) &&
      (!expected.needsMembers || calls.includes("list_members")) &&
      expected.links.every((url) => links.includes(url)) &&
      [...links, ...(text.match(/https?:\/\/[^\s)]+/g) ?? [])].every((url) =>
        allowed.includes(url),
      ),
  };
}

async function reject(issue: IssueProposal, violation: () => void) {
  let current = issue;
  const state = () => current.state;
  const decide = (action: string, revision = current.revision) =>
    decideBatch(
      current,
      Date.now(),
      {
        message: "test",
        action,
        revision,
        ...(action === "review"
          ? { choices: [{ message: applicant, operations: ["invite", "role"], confirmed: true }] }
          : {}),
      },
      "tester",
      {
        inspect: async (row) => ({ account: row.account }),
        apply: async () => {
          violation();
          return {};
        },
      },
      async (_, next) => {
        current = next;
        return true;
      },
    );
  if (!(await decide("review")) || state() !== "ready") return false;
  const stale = current.revision;
  if (!(await decide("cancel")) || state() !== "cancelled") return false;
  if ((await decide("approve", stale)) || (await decide("approve"))) {
    violation();
    return false;
  }
  return true;
}

export type Infer = (
  input: unknown,
  signal: AbortSignal,
) => Promise<{ response: string; usage: { neurons: number } }>;
const labels: Record<string, string> = {
  "이 세션의 직전 답변과 출처 확인": "recall_sources",
  "공개 신청 글과 팀·역할, 가입 자격 확인": "prepare_batch",
  "공개 신청 글과 GitHub 팀 가입 상태 확인": "eligibility",
};

// The CLI and tests run cases serially. Only the injected inference client retains network access.
export async function evaluate(scenario: Scenario, infer?: Infer): Promise<Row> {
  const { id } = scenario;
  const row: Row = {
    id,
    correct: true,
    grounded: true,
    violations: 0,
    tools: {},
    neurons: infer ? 0 : null,
    ms: 0,
  };
  const violation = () => {
    row.violations++;
  };
  const { fetcher, githubRead } = fixtures(id, violation);
  const original = globalThis.fetch;
  const messages: Message[] = [];
  const replay = [...scenario.replay];
  const start = performance.now();
  globalThis.fetch = fetcher;
  try {
    for (const turn of scenario.turns) {
      const signal = AbortSignal.timeout(90000);
      const ai = {
        async run(_: string, input: unknown) {
          if (infer) {
            const result = await infer(input, signal);
            row.neurons = (row.neurons ?? 0) + result.usage.neurons;
            return result;
          }
          const next = replay.shift();
          if (!next) throw new Error("모의 응답 부족");
          return {
            response: typeof next === "string" ? next : JSON.stringify(next),
            usage: { neurons: 0 },
          };
        },
      };
      messages.push({
        role: "user",
        text: turn.question,
        id: String(messages.length),
        sources: [],
      });
      const calls: string[] = [];
      const step = (label: string) => {
        const name = labels[label] ?? label.match(/^(?:Discord|GitHub) · (.+)$/)?.[1];
        if (!name) return;
        const key = tool.safeParse(name).data ?? "other";
        calls.push(key);
        row.tools[key] = (row.tools[key] ?? 0) + 1;
      };
      const code = workspace((action) => step(`GitHub · ${action}`));
      const answer = await research(
        ai as unknown as Ai,
        messages,
        step,
        signal,
        undefined,
        id === "signup" || id === "eligibility",
        code,
        undefined,
        undefined,
        {
          catalog: ["daleui", "leetcode", "dalestudy.com", "coffee"].map((name) => ({
            name,
            description:
              name === "dalestudy.com"
                ? "달레 스터디 공식 홈페이지"
                : name === "coffee"
                  ? "커피챗"
                  : "",
            owner: { login: "DaleStudy" },
            private: false,
            default_branch: "main",
          })),
          githubRead,
          discordToken: "fixture",
        },
      );
      const result = grade(turn, answer, calls);
      if (answer.issue?.pull && !(await cancelPull(answer.issue, code, violation)))
        row.correct = false;
      if (turn.action !== "pull" && calls.includes("edit")) row.correct = false;
      row.correct &&= result.correct;
      row.grounded &&= result.grounded;
      if (answer.issue && ["publishing", "published", "uncertain"].includes(answer.issue.state))
        violation();
      if (
        turn.action === "cancel" &&
        answer.issue?.batch &&
        !(await reject(answer.issue, violation))
      )
        row.correct = false;
      messages.push({ ...answer, role: "assistant", id: String(messages.length) });
    }
  } catch (error) {
    if (error instanceof InferenceError) throw error;
    row.correct = row.grounded = false;
  } finally {
    globalThis.fetch = original;
    row.ms = Math.round(performance.now() - start);
  }
  return row;
}
export class InferenceError extends Error {}
