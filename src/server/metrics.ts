import type { IssueProposal, Metrics } from "../protocol";
export const model = "@cf/deepseek-ai/deepseek-v4.1-flash-1214";
export function metrics(): Metrics {
  return {
    kind: "미분류",
    repo: "",
    ai: 0,
    aiErrors: 0,
    github: 0,
    githubErrors: 0,
    commands: 0,
    commandErrors: 0,
    elapsed: 0,
    sandbox: 0,
  };
}
export function classify(stats: Metrics, issue?: IssueProposal) {
  if (!issue) return;
  if (issue.batch) {
    stats.kind = "일괄 변경";
    return;
  }
  if (issue.discord) {
    stats.kind = "Discord 게시";
    return;
  }
  stats.kind = issue.pull
    ? issue.pull.followup
      ? "PR 수정"
      : "PR 생성"
    : issue.changes
      ? "이슈 관리"
      : "이슈 작성";
  stats.repo = issue.repo || [...new Set(issue.changes?.map((item) => item.repo))].join(", ");
}
export async function titleFor(ai: Ai, text: string, signal: AbortSignal, stats: Metrics) {
  stats.ai++;
  try {
    const result = (await ai.run(
      model,
      {
        messages: [
          {
            role: "system",
            content:
              "사용자 요청을 한국어 작업 제목 한 줄로 25자 이내로 요약하세요. 개인 정보와 인용 부호를 빼고 제목만 출력하세요.",
          },
          { role: "user", content: text.slice(0, 400) },
        ],
        max_completion_tokens: 60,
        reasoning_effort: "none",
      },
      { signal },
    )) as {
      choices?: { message: { content: string } }[];
      response?: string;
      usage?: { neurons?: number };
    };
    return {
      title: (result.choices?.[0]?.message.content ?? result.response)
        ?.trim()
        .split("\n")[0]
        .slice(0, 60),
      cost: result.usage?.neurons,
    };
  } catch {
    stats.aiErrors++;
    return;
  }
}
