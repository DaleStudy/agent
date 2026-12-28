import { z } from "zod";
import type { AccessSnapshot, BatchRow, BatchStep, IssueProposal } from "../protocol";
import { id } from "./discord-data";
import { Rejected } from "./github-user";

export interface Observation {
  original?: string;
  reply?: string;
  reacted?: boolean;
  account?: AccessSnapshot;
}
type Result = { member?: "active" | "pending"; sent?: string };
export interface BatchRemote {
  inspect: (row: BatchRow, step: BatchStep) => Promise<Observation>;
  apply: (row: BatchRow, step: BatchStep) => Promise<Result>;
}
type Save = (from: IssueProposal, to: IssueProposal) => Promise<boolean>;
const choice = z.strictObject({
  message: id,
  operations: z
    .array(z.enum(["invite", "role", "reply", "reaction"]))
    .min(1)
    .max(4),
  confirmed: z.boolean().optional(),
});
const input = z.strictObject({
  message: z.string(),
  revision: z.uuid(),
  action: z.enum(["cancel", "approve", "review", "check", "revise"]),
  choices: z.array(choice).min(1).max(5).optional(),
});
function sameIdentity(old: AccessSnapshot, live: AccessSnapshot) {
  return (
    old.login === live.login &&
    old.githubId === live.githubId &&
    old.teamId === live.teamId &&
    old.team === live.team &&
    old.roleId === live.roleId &&
    old.discordId === live.discordId &&
    old.roleName === live.roleName
  );
}
function unchanged(row: BatchRow, live: Observation) {
  const old = row.account,
    a = live.account;
  if (row.original !== live.original) return false;
  if (!old) return !!row.original;
  return (
    a &&
    sameIdentity(old, a) &&
    a.eligible &&
    old.eligible &&
    a.hasRole === old.hasRole &&
    a.member === old.member
  );
}
function done(row: BatchRow, step: BatchStep, result: Result) {
  step.state = "done";
  step.sent = result.sent;
  step.note =
    result.member === "pending"
      ? "초대 수락 대기"
      : result.member === "active"
        ? "가입 완료"
        : "완료";
  if (row.account) {
    if (result.member) row.account.member = result.member;
    if (step.kind === "role") row.account.hasRole = true;
  }
}
function hold(step: BatchStep, note: string) {
  step.state = "held";
  step.note = note;
}
async function verify(remote: BatchRemote, row: BatchRow, step: BatchStep) {
  const now = await remote.inspect(row, step).catch(() => null);
  if (
    now &&
    unchanged(row, now) &&
    ((step.kind === "reaction" && now.reacted) || (step.kind === "reply" && now.reply))
  ) {
    hold(step, "이미 처리된 작업이에요.");
    return false;
  }
  if (!now) {
    step.state = "failed";
    step.note = "권한이나 자격을 재확인할 수 없어 실행하지 않았어요.";
    return false;
  }
  if (!unchanged(row, now)) {
    hold(step, "계정·자격 또는 상태가 바뀌었어요.");
    return false;
  }
  return true;
}
export async function decideBatch(
  issue: IssueProposal,
  updated: number,
  raw: unknown,
  actor: string,
  remote: BatchRemote,
  save: Save,
) {
  const decision = input.safeParse(raw).data;
  if (!decision || issue.draftOnly || decision.revision !== issue.revision) return false;
  const { action, choices } = decision;
  if ((action === "review") !== !!choices) return false;
  let previous = issue;
  const next = structuredClone(issue);
  const rows = next.batch;
  if (!rows) return false;
  const steps = rows.flatMap((row) => row.steps);
  async function persist(state: IssueProposal["state"]) {
    next.state = state;
    next.revision = crypto.randomUUID();
    const snapshot = structuredClone(next);
    if (!(await save(previous, snapshot))) return false;
    previous = snapshot;
    return true;
  }
  if (
    action === "check" &&
    (issue.state === "retry" || (issue.state === "publishing" && Date.now() - updated >= 120000))
  ) {
    delete next.reviewer;
    for (const row of rows) {
      let unresolved = false;
      for (const step of row.steps) {
        if (!step.by || !["failed", "unknown", "running", "ready", "held"].includes(step.state))
          continue;
        if (unresolved) {
          if (step.state === "ready") hold(step, "앞 단계의 결과를 확인해 주세요.");
          continue;
        }
        const now = await remote.inspect(row, step).catch(() => null);
        if (!now) {
          unresolved = true;
          if (step.state === "running") step.state = "unknown";
          else if (step.state === "ready" || step.state === "held")
            hold(step, "대상 상태를 확인하지 못했어요.");
          continue;
        }
        if (row.original && row.original === now.original) {
          if (step.kind === "reply" && now.reply) {
            done(row, step, { sent: now.reply });
            continue;
          }
          if (step.kind === "reaction" && now.reacted) {
            done(row, step, { sent: row.message });
            continue;
          }
          if (step.kind === "reply" && ["unknown", "running"].includes(step.state)) {
            step.state = "unknown";
            step.note = "답글 전송 여부를 확인하지 못해 재전송하지 않아요.";
            unresolved = true;
            continue;
          }
        }
        const live = now.account;
        if (row.account && live && sameIdentity(row.account, live)) {
          if (step.kind === "invite" && live.member !== "none") {
            done(row, step, { member: live.member });
            continue;
          }
          if (step.kind === "role" && live.hasRole) {
            done(row, step, {});
            continue;
          }
        }
        if (!unchanged(row, now)) {
          hold(step, "계정·자격 또는 상태가 바뀌었어요.");
          continue;
        }
        step.state = "available";
        step.note = "원격 상태 확인 완료 · 다시 승인 필요";
      }
    }
    if (steps.some((s) => ["unknown", "running", "failed"].includes(s.state)))
      return persist("retry");
    return persist(steps.some((s) => s.state === "available") ? "draft" : "published");
  }
  if (action === "cancel" && ["draft", "ready", "retry"].includes(issue.state)) {
    for (const step of steps)
      if (["ready", "available"].includes(step.state)) step.state = "excluded";
    return persist("cancelled");
  }
  if (action === "revise" && issue.state === "ready") {
    for (const step of steps)
      if (step.state === "ready" || (step.state === "excluded" && !steps.some((s) => s.by)))
        step.state = "available";
    delete next.reviewer;
    return persist("draft");
  }
  if (action === "review" && choices && issue.state === "draft") {
    if (new Set(choices.map((c) => c.message)).size !== choices.length) return false;
    for (const c of choices) {
      const row = rows.find((r) => r.message === c.message);
      if (
        !row ||
        row.problem ||
        (row.account && !c.confirmed) ||
        new Set(c.operations).size !== c.operations.length
      )
        return false;
      for (const kind of c.operations) {
        const step = row.steps.find((s) => s.kind === kind && s.state === "available");
        if (!step) return false;
        step.state = "ready";
      }
    }
    for (const step of steps) if (step.state === "available") step.state = "excluded";
    for (const row of rows) {
      const selected = row.steps.filter((s) => s.state === "ready");
      if (!selected.length) continue;
      const now = await remote
        .inspect(row, selected.find((s) => s.kind === "role") ?? selected[0])
        .catch(() => null);
      if (now && unchanged(row, now)) {
        for (const step of selected)
          if ((step.kind === "reaction" && now.reacted) || (step.kind === "reply" && now.reply))
            hold(step, "이미 처리된 작업이에요.");
      } else {
        for (const step of selected)
          hold(step, "계정·권한·자격 또는 기존 상태를 다시 확인해 주세요.");
      }
    }
    next.reviewer = actor;
    return persist(steps.some((s) => s.state === "ready") ? "ready" : "cancelled");
  }
  if (
    action !== "approve" ||
    issue.state !== "ready" ||
    actor !== issue.reviewer ||
    Date.now() - updated > 900000
  )
    return false;
  const at = Date.now();
  for (const s of steps)
    if (s.state === "ready") {
      s.by = actor;
      s.at = at;
    }
  if (!(await persist("publishing"))) return false;
  for (const row of rows) {
    let blocked = false;
    for (const step of row.steps) {
      if (step.state !== "ready") continue;
      if (blocked) {
        hold(step, "앞 단계가 완료되지 않았어요.");
        continue;
      }
      if (!(await verify(remote, row, step))) {
        blocked = true;
        continue;
      }
      step.state = "running";
      step.nonce = crypto.randomUUID().replaceAll("-", "").slice(0, 25);
      if (!(await persist("publishing"))) return false;
      try {
        const result = await remote.apply(row, step);
        done(row, step, result);
      } catch (error) {
        step.state = error instanceof Rejected ? "failed" : "unknown";
        step.note = step.state === "failed" ? "요청이 거절됐어요." : "응답을 확인할 수 없어요.";
        blocked = true;
      }
      if (!(await persist("publishing"))) return false;
    }
  }
  return persist(
    steps.some((s) => s.state === "failed" || s.state === "unknown") ? "retry" : "published",
  );
}
