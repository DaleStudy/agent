import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { cases } from "./cases";
import { evaluate, InferenceError } from "./evaluate";
import { workersAI } from "./inference";
import { compare, passed, type Row, report } from "./report";

async function main() {
  const { values } = parseArgs({
    options: {
      live: { type: "boolean" },
      zero: { type: "boolean" },
      baseline: { type: "string" },
      failed: { type: "string" },
      case: { type: "string" },
      out: { type: "string" },
    },
  });
  if (values.zero && !values.live) throw new Error("--zero는 --live와 함께 사용하세요.");
  if (values.failed && values.case) throw new Error("--case와 --failed 중 하나만 지정하세요.");
  const read = (path: string) => report.parse(JSON.parse(readFileSync(path, "utf8")));
  const baseline = values.baseline ? read(values.baseline) : undefined;
  const rerun = values.failed ? read(values.failed) : undefined;
  const mode = values.live ? "live" : "offline";
  const setting = values.zero ? "zero" : "default";
  if (rerun && (rerun.mode !== mode || rerun.setting !== setting))
    throw new Error("재실행 모드와 모델 설정을 확인해 주세요.");
  const failed = rerun ? rerun.rows.filter((r) => !passed(r)).map((r) => r.id) : undefined;
  const selected = cases.filter((c) =>
    failed ? failed.includes(c.id) : !values.case || values.case === c.id,
  );
  if (!selected.length) throw new Error("실행할 사례가 없습니다.");

  if (
    baseline &&
    (baseline.mode !== mode ||
      baseline.rows.length !== selected.length ||
      selected.some((c) => !baseline.rows.some((r) => r.id === c.id)))
  )
    throw new Error("기준 실행 방식과 사례가 다릅니다.");
  const infer = values.live ? workersAI(!!values.zero) : undefined;
  const rows: Row[] = [];
  for (const scenario of selected) {
    if (infer) console.error(scenario.id);
    rows.push(await evaluate(scenario, infer));
  }
  const result = report.parse({ version: 2, mode, setting, rows });
  console.log(compare(result, baseline));
  if (values.out) writeFileSync(values.out, `${JSON.stringify(result, null, 2)}\n`);
  if (!rows.every(passed)) process.exitCode = 1;
}
main().catch((error) => {
  console.error(
    error?.constructor === Error || error instanceof InferenceError
      ? error.message
      : "실행 옵션, 파일과 통계 형식을 확인해 주세요.",
  );
  process.exitCode = 2;
});
