import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { model } from "../src/server/metrics";
import { cases } from "./cases";
import { evaluate, type Infer, InferenceError } from "./evaluate";
import { compare, passed, type Row, report } from "./report";

function workersAI(zero: boolean): Infer {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !/^[0-9a-f]{32}$/.test(account) || !token)
    throw new Error("Cloudflare 계정과 API 토큰이 필요합니다.");
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`;
  const send = globalThis.fetch;
  let used = 0;
  return async (input, signal) => {
    if (used >= 2500) throw new InferenceError("실행당 사용량 한도 도달");
    try {
      const res = await send(url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(zero ? { ...(input as object), temperature: 0 } : input),
      });
      if (!res.ok) throw new InferenceError(`Workers AI HTTP ${res.status}`);
      const { result } = await res.json<{
        result?: {
          response?: string;
          choices?: { message: { content: string } }[];
          usage?: { neurons: number };
        };
      }>();
      const response = result?.choices?.[0]?.message.content ?? result?.response;
      const neurons = result?.usage?.neurons;
      if (
        typeof response !== "string" ||
        typeof neurons !== "number" ||
        !Number.isFinite(neurons) ||
        neurons < 0
      )
        throw new InferenceError("응답 또는 사용량 누락");
      used += neurons;
      return { response, usage: { neurons } };
    } catch (e) {
      throw e instanceof InferenceError ? e : new InferenceError("모델 호출 실패");
    }
  };
}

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
