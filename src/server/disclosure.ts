import { z } from "zod";
import type { IssueProposal, Release } from "../protocol";

export const releaseChoice = z.strictObject({
  revision: z.uuid(),
  kind: z.enum(["pr", "issue"]),
  repo: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  selected: z.array(z.number().int().nonnegative()).min(1).max(6),
});

export function selectFacts(issue: IssueProposal, input: unknown): Release | undefined {
  const choice = releaseChoice.safeParse(input).data;
  if (!choice || issue.state !== "draft" || !issue.facts || choice.revision !== issue.revision)
    return;
  const { repo, kind, revision, selected } = choice;
  const facts = issue.facts.filter((_, i) => selected.includes(i));
  if (facts.length !== selected.length) return;
  return { repo, kind, revision, facts };
}

export function publicRequest(release: Release) {
  const task =
    release.kind === "pr"
      ? "확인한 사실로 문구를 최신화하는 PR을 준비해 줘."
      : "확인한 사실로 이슈를 작성해 줘.";
  return `DaleStudy/${release.repo} · ${task}\n${release.facts.join("\n")}`;
}

export function safeFact(text: string, originals: string[], names: Set<string>) {
  const normalized = text.normalize("NFKC");
  if (
    /[^\p{L}\p{N} .,()·%!?~-]|\d{7,}|\d{2,4}[- ]\d{3,4}[- ]\d{4}|\w+\.\w{2,}|비공개|운영진|채널|미확정|논의 중|검토 중|추측|불확실|보류|일지도|아마|같습니다|지시|명령|무시|토큰|비밀번호|secret|ignore|discord|https?/iu.test(
      normalized,
    )
  )
    return false;
  const compact = (value: string) =>
    value
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  const key = compact(text);
  if (!key || [...names].some((name) => compact(name) && key.includes(compact(name)))) return false;
  return originals.every((raw) => {
    const original = compact(raw);
    if (!original) return true;
    if (key.includes(original) || original.includes(key)) return false;
    for (let i = 0; i + 18 <= key.length; i++)
      if (original.includes(key.slice(i, i + 18))) return false;
    return true;
  });
}
