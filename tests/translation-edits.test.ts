import { expect, it } from "vitest";
import { translations } from "../src/server/translation-edits";

const labels = translations({
  "src/i18n/ko.ts": '  slug: "reading",\n  tag: "1기 진행 중",\n  icon: "book",',
  "src/i18n/en.json": '  "tag": "Cohort 1"',
  "src/other.ts": '  title: "ignore"',
});
const resolve = (...edits: unknown[]) =>
  labels?.resolve({ title: "Status", body: "공지 반영", edits });
it("limits localized updates to the selected string values and escapes quotes", () => {
  expect(labels?.choices).toEqual([
    [1, "src/i18n/ko.ts", "tag", "1기 진행 중"],
    [2, "src/i18n/en.json", "tag", "Cohort 1"],
  ]);
  const result = resolve(
    { id: 1, value: "2기 예정" },
    { id: 2, value: 'Cohort 2 "planned"', path: "injected.ts" },
  );
  expect(result?.edits).toEqual([
    { path: "src/i18n/ko.ts", old: '  tag: "1기 진행 중",', new: '  tag: "2기 예정",' },
    {
      path: "src/i18n/en.json",
      old: '  "tag": "Cohort 1"',
      new: '  "tag": "Cohort 2 \\"planned\\""',
    },
  ]);
});
it("rejects unlisted, repeated or multiline replacements", () => {
  const item = { id: 1, value: "종료" };
  expect(resolve(item, item)).toBeUndefined();
  expect(resolve(item, { ...item, id: 3 })).toBeUndefined();
  expect(resolve({ id: 1, value: "line 1\nline 2" })).toBeUndefined();
  expect(translations({ "README.md": "text" })).toBeUndefined();
});
