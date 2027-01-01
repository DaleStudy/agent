import { afterEach, expect, it, vi } from "vitest";
import type { Message } from "../src/protocol";
import { research } from "../src/server/research";

afterEach(() => vi.unstubAllGlobals());

function chat(...results: unknown[]) {
  const run = vi.fn(async () => ({
    response: JSON.stringify(results.shift()),
    usage: { neurons: 3 },
  }));
  const history: Message[] = [];
  const send = async (text: string) => {
    history.push({ id: crypto.randomUUID(), role: "user", text, sources: [] });
    const answer = await research(
      { run } as unknown as Ai,
      history,
      vi.fn(),
      new AbortController().signal,
    );
    const reply: Message = { id: crypto.randomUUID(), role: "assistant", ...answer };
    history.push(reply);
    return reply;
  };
  return { send, run };
}

function github(files: Record<string, string> = {}, issues: unknown[] = []) {
  const get = vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    if (path.startsWith("/orgs/"))
      return Response.json(
        ["coffee", "daleui", ".github"].map((name) => ({
          name,
          private: false,
          owner: { login: "DaleStudy" },
          default_branch: "main",
        })),
      );
    if (path === "/search/issues") return Response.json({ items: issues });
    if (path.includes("/git/trees/"))
      return Response.json({
        tree: Object.keys(files)
          .filter((key) => key.startsWith(`${path.split("/")[3]}/`))
          .map((key) => ({ type: "blob", path: key.split("/").slice(1).join("/"), size: 20 })),
      });
    const body = files[path.slice(11).replace("/main/", "/")];
    return body ? new Response(body) : new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", get);
  return get;
}
it("asks for an ambiguous target and pauses at a real duplicate before drafting", async () => {
  github({}, [{ number: 9, title: "신청 안내 개선" }]);
  const { send } = chat(
    { intent: "create", repo: "", keywords: ["신청"] },
    { intent: "create", repo: "coffee", keywords: ["신청"] },
  );
  expect((await send("신청 안내 개선 이슈 만들어 줘")).issue?.state).toBe("choose");
  const dupe = await send("coffee");
  expect(dupe.issue?.state).toBe("duplicate");
  expect(dupe.sources).toEqual([
    { title: "신청 안내 개선", url: "https://github.com/DaleStudy/coffee/issues/9" },
  ]);
});
const form = `name: 버그
description: 문제 보고
body:
  - type: input
    id: os
    attributes:
      label: 운영체제
    validations:
      required: true
  - type: textarea
    attributes:
      label: 참고 사항
`;
it("uses repository fields first and asks for missing required answers only", async () => {
  const get = github({
    "coffee/.github/ISSUE_TEMPLATE/bug.yml": form,
    "coffee/AGENTS.md": "제목은 한국어",
    "coffee/CONTRIBUTING.md": "간단히 작성",
  });
  const { send, run } = chat(
    { intent: "draft", repo: "coffee", keywords: ["모바일"] },
    { form: 0, title: "모바일 신청 오류", answers: {} },
    { form: 0, title: "모바일 신청 오류", answers: { 운영체제: "iOS" } },
  );
  const missing = await send("모바일 신청 오류 이슈 초안만");
  expect(missing.text).toContain("운영체제");
  expect(missing.text).not.toContain("참고 사항");
  const filled = await send("iOS");
  expect(filled.issue).toMatchObject({
    state: "draft",
    form: "coffee/.github/ISSUE_TEMPLATE/bug.yml",
    body: "### 운영체제\n\niOS",
  });
  expect(get.mock.calls.every(([url]) => !url.includes("repos/DaleStudy/.github/"))).toBe(true);
  expect(JSON.stringify(run.mock.calls)).toContain("제목은 한국어");
  expect(filled.sources).toContainEqual({
    title: "coffee/AGENTS.md",
    url: "https://github.com/DaleStudy/coffee/blob/main/AGENTS.md",
  });
  expect(filled.sources).toContainEqual({
    title: "coffee/CONTRIBUTING.md",
    url: "https://github.com/DaleStudy/coffee/blob/main/CONTRIBUTING.md",
  });
});
it("follows the organization github skill and shows it as a source", async () => {
  github({
    "skills/skills/github/SKILL.md": "---\nname: github\n---\n\n# GitHub\n\n이슈는 짧게 쓴다",
  });
  const { send, run } = chat(
    { intent: "draft", repo: "coffee", keywords: ["알림"] },
    {
      form: 0,
      title: "알림 개선",
      answers: { 배경: "배경", "할 일": "할 일", "완료 조건": "확인" },
    },
  );
  const draft = await send("알림 개선 이슈 초안만");
  expect(draft.issue).toMatchObject({ state: "draft" });
  const prompt = JSON.stringify(run.mock.calls.at(-1));
  expect(prompt).toContain("이슈는 짧게 쓴다");
  expect(prompt).not.toContain("name: github");
  expect(draft.sources).toContainEqual({
    title: "skills/skills/github/SKILL.md",
    url: "https://github.com/DaleStudy/skills/blob/main/skills/github/SKILL.md",
  });
});
it("inherits the organization form unless a repository config overrides it", async () => {
  const files = { ".github/.github/ISSUE_TEMPLATE/bug.yaml": form };
  github(files);
  const first = await chat(
    { intent: "create", repo: "daleui" },
    { form: 0, title: "오류", answers: { 운영체제: "Android" } },
  ).send("daleui 이슈 작성");
  expect(first.issue).toMatchObject({
    state: "ready",
    board: false,
    form: ".github/.github/ISSUE_TEMPLATE/bug.yaml",
  });
  github({ ...files, "coffee/.github/ISSUE_TEMPLATE/config.yml": "blank_issues_enabled: true" });
  const next = await chat(
    { intent: "create", repo: "coffee" },
    {
      form: 0,
      title: "안내",
      answers: { 배경: "신청 경로", "할 일": "문구 수정", "완료 조건": "링크 표시" },
    },
  ).send("커피챗 신청 안내 개선 이슈");
  expect(next.issue).toMatchObject({ state: "ready", board: true, form: "기본 구성" });
});

it("keeps duplicate confirmation separate from final approval and preserves the title during revisions", async () => {
  const calls = github({}, [{ number: 4, title: "신청 안내" }]);
  const draft = {
    form: 0,
    title: "가입 문서 개선",
    answers: { 배경: "참여", "할 일": "문서 개선", "완료 조건": ["명령어 확인", "모바일 확인"] },
  };
  const { send, run } = chat(
    { intent: "create", repo: "coffee", keywords: ["신청"] },
    draft,
    draft,
  );
  await send("신청 안내 개선 이슈");
  expect((await send("새 이슈 계속 작성")).issue).toMatchObject({
    state: "ready",
    title: draft.title,
  });
  const updated = await send("모바일 추가");
  expect(updated.issue?.body).toContain("- [ ] 모바일 확인");
  expect(JSON.stringify(run.mock.calls.at(-1))).toContain(draft.title);
  expect(calls.mock.calls.filter(([url]) => url.includes("/search/issues"))).toHaveLength(1);
});

it.each([[{ repo: "coffee", terms: ["문서"] }], { intent: "create", repo: "coffee" }])(
  "keeps explicit draft-only requests off the publication path even if the planner disagrees (%j)",
  async (plan) => {
    github({ "coffee/AGENTS.md": "기존 절차 참고" });
    const { send } = chat(plan, {
      form: 0,
      title: "신청 안내",
      answers: { 배경: "참여", "할 일": "정리", "완료 조건": "모바일 확인" },
    });
    const reply = await send("DaleStudy/coffee에 신청 안내 이슈 초안만 작성해 줘. 게시하지 마.");
    expect(reply.issue).toMatchObject({ repo: "coffee", state: "draft", draftOnly: true });
  },
);
