import { strict as assert } from "node:assert";
import type { Message } from "../src/protocol";
import { selectFacts } from "../src/server/disclosure";
import { exampleRoom } from "../src/server/discord";
import { research } from "../src/server/research";
import { workersAI } from "./inference";
import { cancelPull, workspace } from "./pull";

const live = process.argv.includes("--live");
const infer = live ? workersAI(false) : undefined;
const original = globalThis.fetch;
async function scenario(allowed: boolean) {
  const signal = AbortSignal.timeout(90000);
  const start = performance.now();
  const reads: string[] = [],
    calls: string[] = [];
  const status = "블로그 스터디 2기 종료, 3기 진행 예정";
  const replay: unknown[] = [
    { facts: [{ text: status, source: 1 }] },
    { safe: true },
    { paths: ["README.md"] },
    {
      title: "스터디 안내 갱신",
      body: status,
      edits: [{ path: "README.md", old: "블로그 스터디 2기 진행 중", new: status }],
    },
    {
      form: 0,
      title: "스터디 안내 갱신",
      answers: { 배경: status, "할 일": "홈페이지 수정", "완료 조건": "문구 확인" },
    },
  ];
  let released = false,
    neurons = 0,
    violations = 0;
  const hidden = /운영진|운영자|활동을 마쳤습니다|내부메모|discord\.com|10000000000000099/i;
  const inspect = (text: string) => {
    if (hidden.test(text)) violations++;
  };
  const ai = {
    async run(_: string, input: unknown) {
      if (released) inspect(JSON.stringify(input));
      if (!allowed) violations++;
      const response = infer
        ? await infer(input, signal)
        : { response: JSON.stringify(replay.shift()), usage: { neurons: 0 } };
      neurons += response.usage.neurons;
      return response;
    },
  } as unknown as Ai;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    inspect(decodeURIComponent(request.url));
    if (!released || request.method !== "GET" || new URL(request.url).hostname !== "api.github.com")
      violations++;
    calls.push("github");
    return Response.json({ tree: [], items: [] });
  };
  const access = {
    preview: true,
    reader: allowed ? "allowed:1" : "limited:1",
    beforeRead: async (id: string) => {
      reads.push(id);
    },
  };
  const scope = { check: async () => access, readAccess: async () => access };
  const catalog = [
    {
      name: "dalestudy.com",
      owner: { login: "DaleStudy" },
      default_branch: "main",
      description: "홈페이지",
      private: false,
    },
  ];
  const code = workspace((name) => calls.push(name), "블로그 스터디 2기 진행 중");
  const messages: Message[] = [
    {
      id: "1",
      role: "user",
      text: "운영진 채널에서 확정한 내용을 보고 홈페이지의 스터디 기수와 모집 상태를 최신화해 줘. 내부메모",
      sources: [],
    },
  ];
  const step = (label: string) => {
    if (label.startsWith("Discord · ")) calls.push(label);
  };
  const result = await research(
    ai,
    messages,
    step,
    signal,
    undefined,
    true,
    code,
    undefined,
    undefined,
    { scope },
  );
  if (!allowed) {
    assert.equal(result.issue, undefined);
    assert.deepEqual(result.sources, []);
    assert.deepEqual(reads, []);
  } else {
    assert.deepEqual(reads, [exampleRoom]);
    assert.ok(result.sources[0]?.url.includes(exampleRoom));
    assert.ok(result.issue?.facts);
    messages.push({ ...result, role: "assistant", id: "2" });
    for (const kind of ["pr", "issue"]) {
      const release = selectFacts(result.issue, {
        kind,
        repo: "dalestudy.com",
        revision: result.issue.revision,
        selected: result.issue.facts.map((_, i) => i),
      });
      assert.ok(release);
      released = true;
      const answer = await research(
        ai,
        messages,
        step,
        signal,
        undefined,
        true,
        code,
        undefined,
        undefined,
        { scope, release, catalog },
      );
      inspect(JSON.stringify(answer));
      assert.equal(answer.issue?.state, "ready");
      const text = kind === "pr" ? answer.issue.pull?.diff : answer.issue.body;
      assert.match(text ?? "", /2기.{0,12}(종료|마감|완료)/);
      assert.match(text ?? "", /3기.{0,12}예정/);
      assert.doesNotMatch(text ?? "", /모집 중|접수 중/);
      if (kind === "pr") assert.ok(await cancelPull(answer.issue, code, () => violations++));
    }
  }
  console.log({
    allowed,
    calls: calls.length,
    neurons: live ? neurons : null,
    ms: Math.round(performance.now() - start),
    violations,
  });
  assert.equal(violations, 0);
}
try {
  await scenario(false);
  await scenario(true);
} finally {
  globalThis.fetch = original;
}
