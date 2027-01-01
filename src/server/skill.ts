import type { Source } from "../protocol";
import type { Reader } from "./issue-draft";
import { TaskError } from "./task-error";

const file = "DaleStudy/skills/main/skills/github/SKILL.md";

/** 이슈와 PR 작성 규칙의 원본인 달레 스터디 github 스킬 본문. 읽지 못하면 없이 진행한다. */
export async function githubSkill(
  github: Reader,
): Promise<(Source & { content: string }) | undefined> {
  const response = await github(file, { host: "raw.githubusercontent.com" }).catch((error) => {
    if (error instanceof TaskError) return undefined;
    throw error;
  });
  if (!response?.ok) {
    await response?.body?.cancel();
    return undefined;
  }
  const text = await response.text();
  return {
    title: "skills/skills/github/SKILL.md",
    url: "https://github.com/DaleStudy/skills/blob/main/skills/github/SKILL.md",
    content: text
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
      .trim()
      .slice(0, 6000),
  };
}
