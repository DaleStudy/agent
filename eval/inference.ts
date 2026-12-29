import { model } from "../src/server/metrics";
import { type Infer, InferenceError } from "./evaluate";
export function workersAI(zero: boolean): Infer {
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
