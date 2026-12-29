import { z } from "zod";
import type { Source } from "../protocol";
import { TaskError } from "./task-error";

const keyword = z
  .string()
  .trim()
  .max(32)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}-]*$/u)
  .refine((t) => !/^(?:AND|OR|NOT|\d{15,})$/i.test(t));
const input = z.strictObject({ repo: z.string(), terms: z.array(keyword).min(1).max(3) });
const result = z.object({
  incomplete_results: z.boolean().optional(),
  total_count: z.number().int().nonnegative(),
  items: z.array(
    z.object({
      number: z.number().int().positive(),
      title: z.string(),
      body: z.string().nullish(),
      state: z.enum(["open", "closed"]),
    }),
  ),
});

type Lookup = { scope: string; hits: { source: Source; text: string }[] };
export type SearchIssues = (args: Record<string, unknown>) => Promise<Lookup>;
export class IssueSearchInputError extends TaskError {}

export function issueSearch(
  repositories: () => Promise<{ name: string }[]>,
  github: (path: string) => Promise<Response>,
  selected: (repo: string) => void,
): SearchIssues {
  return async (args) => {
    const query = input.safeParse(args).data;
    if (!query) throw new IssueSearchInputError("저장소 이름과 짧은 검색어 1~3개를 확인해 주세요.");
    const repo = (await repositories()).find(
      (r) => r.name.toLowerCase() === query.repo.toLowerCase(),
    );
    if (!repo) throw new TaskError("DaleStudy 공개 저장소 이름을 확인해 주세요.");
    selected(repo.name);
    const terms = query.terms.join(" ");
    const root = `DaleStudy/${repo.name}`;
    const params = new URLSearchParams({
      q: `repo:${root} is:issue in:title,body,comments ${terms}`,
      per_page: "5",
    });
    const response = await github(`search/issues?${params}`);
    const data = response.ok && result.safeParse(await response.json()).data;
    if (!data) throw new TaskError("GitHub 이슈 검색 결과를 확인하지 못했어요.");
    const hits = data.items.slice(0, 5).map((item) => ({
      source: {
        title: `${root}#${item.number} · ${item.title}`,
        url: `https://github.com/${root}/issues/${item.number}`,
      },
      text: `${item.state} · ${item.body?.slice(0, 400) ?? ""}`,
    }));
    return {
      scope: `${root} 이슈 ‘${terms}’ 검색 · ${data.total_count}건 중 ${hits.length}건 확인${data.incomplete_results ? " (일부 결과만 수신)" : ""}`,
      hits,
    };
  };
}
