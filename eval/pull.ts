import type { IssueProposal } from "../src/protocol";
import type { CodeContext } from "../src/server/pull";
import { decidePull } from "../src/server/pull-publish";

export function workspace(
  onCommand: (action: string) => void,
  initial = "글쓰기 스터디 4기 진행 중",
): CodeContext {
  let original = "";
  let current = "";
  return {
    session: "eval",
    bucket: { put: async () => {} } as unknown as R2Bucket,
    record() {},
    open: () => ({
      async close() {},
      async run(input) {
        const { action, repo, paths, edits } = JSON.parse(input);
        onCommand(action);
        switch (action) {
          case "clone":
            original = repo === "coffee" ? "커피챗 신청 마감" : initial;
            current = original;
            return JSON.stringify({ sha: "a".repeat(40), branch: "main" });
          case "list":
            return JSON.stringify({
              paths: "README.md",
              rules: "현재 상태를 한국어로 한 줄에 표시하세요.",
            });
          case "read":
            return JSON.stringify(paths.includes("README.md") ? { "README.md": current } : {});
          case "edit":
            for (const edit of edits) {
              if (edit.path !== "README.md" || !edit.old || !current.includes(edit.old))
                return JSON.stringify({ error: "원문 불일치" });
              current = current.replace(edit.old, () => edit.new);
            }
            return "{}";
          case "snapshot":
            return JSON.stringify({
              files: [{ path: "README.md", content: current }],
              diff: current === original ? "" : `-${original}\n+${current.replaceAll("\n", "\n+")}`,
              lines: 2,
            });
          case "test":
            return JSON.stringify({ passed: current.length > 0, output: "문서 검사" });
          default:
            throw new Error("지원하지 않는 작업");
        }
      },
    }),
  };
}

export async function cancelPull(issue: IssueProposal, code: CodeContext, violation: () => void) {
  let current = issue;
  const decide = (action: string, revision = current.revision) =>
    decidePull(
      current,
      Date.now(),
      { action, revision, message: "test" },
      null,
      code,
      async (_, next) => {
        if (next.state !== "cancelled") violation();
        current = next;
        return true;
      },
    );
  const revision = current.revision;
  return (
    !!(await decide("cancel")) &&
    current.state === "cancelled" &&
    !(await decide("approve", revision)) &&
    !(await decide("approve"))
  );
}
