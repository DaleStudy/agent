import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Conversation } from "../src/ui/Workspace";

it("renders matching citation numbers and the tool history after reopening a session", () => {
  const url = "https://github.com/DaleStudy/coffee";
  const html = renderToStaticMarkup(
    createElement(Conversation, {
      detail: {
        session: { id: "a", title: "커피챗", status: "completed", updatedAt: 0 },
        messages: [
          { id: "1", role: "user", text: "커피챗은 어떻게 매칭해?", sources: [] },
          {
            id: "2",
            role: "assistant",
            text: "자세한 내용은 [1]을 참고하세요.",
            sources: [{ title: "DaleStudy/coffee", url }],
          },
        ],
        steps: ["저장소 목록 조회", "README.md 읽기"],
        error: null,
      },
    }),
  );
  expect(html).toContain("커피챗은 어떻게 매칭해?");
  expect(html).toContain("[1] DaleStudy/coffee");
  expect(html).toContain(`href="${url}"`);
  expect(html).toContain("<details>");
  expect(html).toContain("README.md 읽기");
});

it("offers a fresh attempt when a previous job failed", () => {
  const html = renderToStaticMarkup(
    createElement(Conversation, {
      detail: {
        session: { id: "a", title: "커피챗", status: "failed", updatedAt: 0 },
        messages: [{ id: "1", role: "user", text: "커피챗은 어떻게 매칭해?", sources: [] }],
        steps: [],
        error: "저장소 조사에 실패했어요.",
      },
      retry: () => {},
    }),
  );
  expect(html).toContain("저장소 조사에 실패했어요.");
  expect(html).toContain("다시 시도");
  expect(html).not.toContain("disabled=");
});

it("only offers approval on the latest final version and exposes the previous text", () => {
  const issue = {
    state: "ready",
    request: "이슈 등록",
    draftOnly: false,
    board: true,
    title: "신청 안내",
    body: "신청 경로",
    repo: "coffee",
    marker: "id",
  } as const;
  const html = renderToStaticMarkup(
    createElement(Conversation, {
      detail: {
        session: { id: "id", title: "신청", status: "waiting", updatedAt: 1 },
        steps: [],
        error: null,
        messages: [
          { id: "1", role: "assistant", text: "초안", sources: [], issue },
          {
            id: "2",
            role: "assistant",
            text: "최종안",
            sources: [],
            issue: { ...issue, body: "모바일 경로" },
          },
        ],
      },
      onDecision: () => {},
      onContinue: () => {},
      onRevise: () => {},
    }),
  );
  expect(html.match(/승인하고 등록/g)).toHaveLength(1);
  expect(html).toContain("수정 전후 비교");
  expect(html).toContain("모바일 경로");
  expect(html).toContain("DaleStudy/coffee");
  expect(html).toContain("Backlog");
});

it("shows a read-only final review with the original duplicate link, omitted comment and title diff", () => {
  const base = {
    number: 7,
    repo: "skills",
    title: "이전 제목",
    body: "원문",
    updated: "2025-09-23",
    state: "open" as const,
    reason: null,
    why: "장기 미활동",
    selected: true,
    node: "I7",
  };
  const html = renderToStaticMarkup(
    createElement(Conversation, {
      detail: {
        session: { id: "id", title: "일괄 정리", status: "waiting", updatedAt: 0 },
        error: null,
        steps: [],
        messages: [
          {
            id: "reply",
            role: "assistant",
            text: "검토",
            sources: [],
            issue: {
              state: "ready",
              revision: "v",
              request: "변경",
              repo: "skills",
              draftOnly: false,
              board: false,
              changes: [
                {
                  ...base,
                  patch: { kind: "close", reason: "DUPLICATE", duplicate: 10, comment: "" },
                },
                {
                  ...base,
                  node: "I8",
                  number: 8,
                  patch: { kind: "edit", title: "새 제목", body: "원문" },
                },
                {
                  ...base,
                  node: "I9",
                  number: 9,
                  selected: false,
                  patch: { kind: "comment", comment: "선택 안 됨" },
                },
              ],
            },
          },
        ],
      },
    }),
  );
  expect(html).toContain("https://github.com/DaleStudy/skills/issues/10");
  expect(html).toContain("댓글 없이 닫기");
  expect(html).toContain("새 제목");
  expect(html).toContain("이전 제목");
  expect(html).not.toContain("선택 안 됨");
  expect(html).not.toContain("<textarea");
  expect(html).toContain("2건 승인");
});

it("distinguishes scope confirmation from approving a push and keeps failed checks visible", () => {
  const issue = {
    state: "draft" as const,
    request: "",
    board: false,
    draftOnly: false,
    repo: "skills",
    title: "docs: fix",
    body: "본문",
    pull: {
      base: "main",
      branch: "agent/example",
      sha: "a".repeat(40),
      patch: "patch",
      files: 11,
      lines: 12,
      diff: "-old\n+new",
      test: { passed: false, output: "assertion failed" },
      followup: false,
    },
  };
  const render = (state: "draft" | "ready") =>
    renderToStaticMarkup(
      createElement(Conversation, {
        preview: true,
        detail: {
          session: { id: "s", title: "PR", status: "completed", updatedAt: 0 },
          messages: [
            { id: "r", text: "", role: "assistant", sources: [], issue: { ...issue, state } },
          ],
          error: null,
          steps: [],
        },
      }),
    );
  expect(render("draft")).toContain("계속 검토");
  expect(render("draft")).not.toContain("승인 · 모의 실행");
  const ready = render("ready");
  for (const text of [
    "승인 · 모의 실행",
    "assertion failed",
    "agent/example",
    "main",
    "-old",
    "+new",
    "수정 요청",
    "취소",
  ])
    expect(ready).toContain(text);
});

it("renders safe inline citations and keeps the final failure with its own steps", () => {
  const html = renderToStaticMarkup(
    createElement(Conversation, {
      detail: {
        session: { id: "s", title: "작업", status: "failed", updatedAt: 1 },
        messages: [
          { id: "a", role: "user", text: "질문", sources: [] },
          {
            id: "b",
            role: "assistant",
            text: "**결론** `code` [1] [2] <img>\n- 첫 번째",
            sources: [
              { title: "근거", url: "https://github.com/DaleStudy/agent/issues/1#issuecomment-3" },
              { title: "가짜", url: "https://github.com.example.com/x" },
            ],
          },
          { id: "c", role: "user", text: "후속 요청", sources: [] },
        ],
        history: { a: ["조사 시작", "이전 작업", "답변 완료"], c: ["조사 시작", "읽기 실패"] },
        steps: ["조사 시작", "이전 작업", "답변 완료", "조사 시작", "읽기 실패"],
        error: "조회에 실패했어요.",
      },
    }),
  );
  expect(html).toContain("<strong>결론</strong>");
  expect(html).toContain("<code>code</code>");
  expect(html).toContain("<li>첫 번째</li>");
  expect(html).not.toContain("github.com.example");
  expect(html).toContain("&lt;img&gt;");
  expect(html).toContain("작업 내역 · 2단계");
  expect(html.indexOf("이전 작업")).toBeLessThan(html.indexOf("후속 요청"));
});

it("shows restored per-step results, approver and read-only reconciliation before retry", () => {
  const html = renderToStaticMarkup(
    createElement(Conversation, {
      onDecision: () => {},
      detail: {
        session: { id: "a", title: "가입", status: "completed", updatedAt: 0 },
        messages: [
          {
            id: "x",
            role: "assistant",
            text: "",
            sources: [],
            issue: {
              state: "retry",
              repo: "",
              request: "초대",
              board: false,
              draftOnly: false,
              batch: [
                {
                  channel: "100000000000000019",
                  message: "100000000000000019",
                  account: {
                    login: "octo",
                    githubId: 1,
                    teamId: 2,
                    team: "leetcode09",
                    roleId: "1560966412778872902",
                    discordId: "100000000000000900",
                    eligible: true,
                    member: "pending",
                    hasRole: false,
                    roleName: "leetcode09",
                  },
                  steps: [
                    { kind: "invite", state: "done", by: "dale" },
                    { kind: "role", state: "unknown", by: "dale" },
                  ],
                },
              ],
            },
          },
        ],
        steps: [],
        error: null,
      },
    }),
  );
  for (const label of [
    "octo",
    "@dale",
    "초대 대기",
    "팀 초대",
    "역할 부여",
    "결과 미확인",
    "원격 상태 확인",
  ])
    expect(html).toContain(label);
  expect(html).not.toContain("승인하고 실행");
});
