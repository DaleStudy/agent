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
