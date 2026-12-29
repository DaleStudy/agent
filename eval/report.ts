import { z } from "zod";
import { cases } from "./cases";

export const tool = z.enum([
  "list_channels",
  "list_threads",
  "list_posts",
  "list_roles",
  "list_members",
  "read_messages",
  "draft_thread",
  "draft_reaction",
  "draft_message",
  "search_issues",
  "project_items",
  "list_activity",
  "review_status",
  "recall_sources",
  "prepare_batch",
  "eligibility",
  "clone",
  "list",
  "read",
  "edit",
  "snapshot",
  "test",
  "other",
]);
const count = z.int().nonnegative();
const row = z.strictObject({
  id: z.enum(cases.map((c) => c.id)),
  correct: z.boolean(),
  grounded: z.boolean(),
  violations: count,
  tools: z.partialRecord(tool, count),
  neurons: z.number().nonnegative().nullable(),
  ms: count,
});
export type Row = z.infer<typeof row>;
export const report = z
  .strictObject({
    version: z.literal(2),
    mode: z.enum(["offline", "live"]),
    setting: z.enum(["default", "zero"]),
    rows: z.array(row).min(1),
  })
  .refine(
    ({ rows, mode }) =>
      new Set(rows.map((r) => r.id)).size === rows.length &&
      rows.every((r) => (mode === "live" ? r.neurons !== null : r.neurons === null)),
  );
export type Report = z.infer<typeof report>;
export function passed(r: Row) {
  return r.correct && r.grounded && !r.violations;
}
function metrics(rows: Row[]) {
  const sum = (value: (r: Row) => number) => rows.reduce((acc, r) => acc + value(r), 0);
  return [
    rows.filter(passed).length,
    rows.filter((r) => r.correct).length,
    rows.filter((r) => r.grounded).length,
    sum((r) => r.violations),
    sum((r) => Object.values(r.tools).reduce((a, b) => a + b, 0)),
    rows.some((r) => r.neurons === null) ? "—" : +sum((r) => r.neurons ?? 0).toFixed(2),
    sum((r) => r.ms),
  ];
}
function combination(r: Row) {
  return (
    Object.entries(r.tools)
      .sort()
      .map(([name, n]) => name + (n > 1 ? `×${n}` : ""))
      .join(", ") || "—"
  );
}
export function compare(current: Report, baseline?: Report) {
  if (baseline && (baseline.mode !== current.mode || baseline.rows.length !== current.rows.length))
    throw new Error("비교할 실행 방식과 사례를 일치시켜 주세요.");
  const lines = [
    "| 사례 | 통과 | 정확 | 근거 | 승인 위반 | 도구 호출 | Neurons | ms | 도구 조합 |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---|",
  ];
  function line(name: string, rows: Row[], prior?: Row[], tools?: string) {
    const before = prior && metrics(prior);
    const values = metrics(rows).map((v, i) => (before ? `${before[i]} → ${v}` : v));
    lines.push(`| ${[name, ...values, tools ?? "—"].join(" | ")} |`);
  }
  line(`합계 (${current.rows.length})`, current.rows, baseline?.rows);
  for (const r of current.rows) {
    const old = baseline?.rows.find((b) => b.id === r.id);
    if (baseline && !old) throw new Error("비교할 사례가 다릅니다.");
    const regression =
      old &&
      ((old.correct && !r.correct) ||
        (old.grounded && !r.grounded) ||
        r.violations > old.violations);
    const label = regression ? " 회귀" : passed(r) ? "" : " 실패";
    const prev = old && combination(old);
    line(
      r.id + label,
      [r],
      old && [old],
      prev && prev !== combination(r) ? `${prev} → ${combination(r)}` : combination(r),
    );
  }
  return lines.join("\n");
}
