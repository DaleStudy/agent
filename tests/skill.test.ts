import { expect, it, vi } from "vitest";
import type { Reader } from "../src/server/issue-draft";
import { githubSkill } from "../src/server/skill";
import { TaskError } from "../src/server/task-error";

const reader = (respond: () => Promise<Response>) => vi.fn(respond) as unknown as Reader;

it("reads the github skill body without its frontmatter", async () => {
  const github = reader(async () => new Response("---\nname: github\n---\n\n# GitHub\n\n규칙"));
  expect(await githubSkill(github)).toEqual({
    title: "skills/skills/github/SKILL.md",
    url: "https://github.com/DaleStudy/skills/blob/main/skills/github/SKILL.md",
    content: "# GitHub\n\n규칙",
  });
  expect(github).toHaveBeenCalledWith("DaleStudy/skills/main/skills/github/SKILL.md", {
    host: "raw.githubusercontent.com",
  });
});

it("continues without the skill when GitHub cannot serve it", async () => {
  expect(
    await githubSkill(reader(async () => new Response(null, { status: 404 }))),
  ).toBeUndefined();
  expect(
    await githubSkill(
      reader(async () => {
        throw new TaskError("GitHub 조회 실패");
      }),
    ),
  ).toBeUndefined();
});

it("does not swallow an aborted task", async () => {
  const aborted = new DOMException("aborted", "AbortError");
  await expect(
    githubSkill(
      reader(async () => {
        throw aborted;
      }),
    ),
  ).rejects.toBe(aborted);
});
