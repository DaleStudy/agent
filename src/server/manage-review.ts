import { z } from "zod";
import type { IssueProposal } from "../protocol";
import type { Account } from "./github-user";
import { applyChanges } from "./manage-write";

const comment = z.string().max(65536);
const patch = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("edit"),
    title: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[^\r\n]+$/),
    body: z.string().max(65536),
  }),
  z.strictObject({ kind: z.literal("comment"), comment: comment.refine((text) => !!text.trim()) }),
  z.strictObject({
    kind: z.literal("close"),
    reason: z.enum(["COMPLETED", "NOT_PLANNED", "DUPLICATE"]),
    duplicate: z.number().int().positive().optional(),
    comment,
  }),
  z.strictObject({ kind: z.literal("reopen") }),
]);
const decisionSchema = z.strictObject({
  message: z.string(),
  action: z.enum(["review", "revise", "cancel", "approve", "retry", "check"]),
  revision: z.string(),
  choices: z
    .array(z.strictObject({ index: z.number().int().nonnegative(), patch }))
    .min(1)
    .max(5)
    .optional(),
});
export async function decideChanges(
  issue: IssueProposal,
  updated: number,
  body: unknown,
  user: Account | null,
  transition: (from: IssueProposal, to: IssueProposal) => Promise<boolean>,
) {
  const data = decisionSchema.safeParse(body);
  if (!issue.changes || !data.success || data.data.revision !== issue.revision) return;
  const { action, choices } = data.data;
  let current = issue;
  const save = async (update: Partial<IssueProposal>) => {
    const next = { ...current, ...update, revision: crypto.randomUUID() };
    if (!(await transition(current, next))) return false;
    current = next;
    return true;
  };
  if (action === "review") {
    if (
      issue.state !== "draft" ||
      !choices ||
      new Set(choices.map((c) => c.index)).size !== choices.length
    )
      return;
    const changes = issue.changes.map((item) => ({ ...item, selected: false }));
    for (const { index, patch: p } of choices) {
      const item = changes[index];
      if (!item || p.kind !== item.patch.kind) return;
      if (
        p.kind === "edit" &&
        (!p.title.trim() || (p.title === item.title && p.body === item.body))
      )
        return;
      if (
        p.kind === "close" &&
        (p.reason === "DUPLICATE"
          ? !p.duplicate || p.duplicate === item.number
          : p.duplicate !== undefined)
      )
        return;
      item.patch = p;
      item.selected = true;
    }
    if (await save({ state: "ready", changes })) return "선택한 이슈 최종안 확인";
    return;
  }
  if (choices) return;
  if (action === "revise" && issue.state === "ready") {
    if (await save({ state: "draft" })) return "이슈 변경안 수정";
    return;
  }
  if (action === "cancel" && ["draft", "ready", "retry"].includes(issue.state)) {
    if (await save({ state: "cancelled" })) return "남은 변경 취소";
    return;
  }
  const allowed =
    (action === "approve" && issue.state === "ready") ||
    (action === "retry" && issue.state === "retry") ||
    (action === "check" && issue.state === "publishing" && Date.now() - updated > 120000);
  if (!allowed || !issue.changes.some((c) => c.selected) || !(await save({ state: "publishing" })))
    return;
  const changes = await applyChanges(issue.changes, user, async (items) => {
    if (!(await save({ changes: items }))) throw new Error("작업 상태가 변경됐어요.");
  });
  const failed = changes.some((c) => c.selected && !c.done);
  if (await save({ state: failed ? "retry" : "published", simulated: !user, changes })) {
    if (failed) return "일부 이슈 확인 필요";
    return user ? "이슈 변경 완료" : "이슈 변경 모의 실행 완료";
  }
}
