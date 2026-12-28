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
