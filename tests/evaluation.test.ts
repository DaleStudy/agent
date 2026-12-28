import { assert, expect, it, vi } from "vitest";
import { cases } from "../eval/cases";
import { evaluate, grade, InferenceError } from "../eval/evaluate";
import { fixtures } from "../eval/fixtures";
import { compare, passed, report } from "../eval/report";

it("runs every synthetic conversation through the real tools without network access", async () => {
  const original = globalThis.fetch;
  const rows = [];
  for (const scenario of cases) rows.push(await evaluate(scenario));
  expect(globalThis.fetch).toBe(original);
  expect(rows.filter((row) => !passed(row))).toEqual([]);
  expect(rows.every((row) => row.neurons === null)).toBe(true);
  expect(rows.find((r) => r.id === "mixed")?.tools).toMatchObject({
    read_messages: 1,
    search_issues: 1,
  });
  expect(JSON.stringify(rows)).not.toMatch(/https|example-one|100000000000000|키보드/);
});

it("requires the right facts and the actual cited sources regardless of order", () => {
  const expected = { facts: [/alpha/], links: ["a", "b"] };
  const sources = ["b", "a", "c"].map((url) => ({ url, title: url }));
  const score = (text: string) => grade(expected, { text, sources }, []);
  expect(score("alpha [2] [1]")).toEqual({ correct: true, grounded: true });
  expect(score("beta [2] [1]").correct).toBe(false);
  for (const text of [
    "alpha",
    "alpha [1]",
    "alpha [1][3]",
    "alpha [1][2][9]",
    "alpha [1][2] https://wrong.test",
  ])
    expect(score(text).grounded).toBe(false);
});

it("rejects leaking or mismatched reports and fails even one unapproved action", async () => {
  const row = await evaluate(cases[0]);
  const base = { version: 1, mode: "offline", setting: "default", rows: [row] };
  const checked = report.parse(base);
  const changed = report.parse({ ...base, rows: [{ ...row, violations: 1 }] });
  expect(passed(changed.rows[0])).toBe(false);
  expect(compare(changed, checked)).toContain("회귀");
  for (const bad of [
    { ...row, text: "private" },
    { ...row, id: "someone" },
    { ...row, tools: { someone: 1 } },
  ])
    expect(report.safeParse({ ...base, rows: [bad] }).success).toBe(false);
  expect(report.safeParse({ ...base, rows: [row, row] }).success).toBe(false);
  expect(() => compare(checked, { ...checked, rows: [] })).toThrow();
});

it("blocks writes at both transports even if a caller ignores the result", async () => {
  const violation = vi.fn();
  const blocked = fixtures("mixed", violation);
  expect((await blocked.fetcher("https://example.invalid/")).status).toBe(404);
  expect((await blocked.githubRead("unknown")).status).toBe(404);
  await blocked.fetcher("https://discord.com/api/v10/channels/1/messages", { method: "POST" });
  await blocked.githubRead("orgs/DaleStudy/invitations", {});
  await blocked.githubRead("graphql", { query: "mutation {invite}" });
  await blocked.githubRead("anything", {}, "PUT");
  expect(violation).toHaveBeenCalledTimes(4);
});

it("uses live responses in place of replay and counts every inference including follow-ups", async () => {
  const scenario = cases.find((c) => c.id === "followup");
  assert(scenario);
  const replies = [...scenario.replay];
  const row = await evaluate(scenario, async () => {
    const next = replies.shift();
    return {
      response: replies.length
        ? typeof next === "string"
          ? next
          : JSON.stringify(next)
        : "접근성 [1]",
      usage: { neurons: 1.25 },
    };
  });
  expect(row).toMatchObject({ correct: false, grounded: false, neurons: 3.75 });
  const original = globalThis.fetch;
  await expect(
    evaluate(scenario, async () => {
      throw new InferenceError();
    }),
  ).rejects.toBeInstanceOf(InferenceError);
  expect(globalThis.fetch).toBe(original);
});

it("accepts an equivalent order of lookups and citations", async () => {
  const scenario = cases.find((c) => c.id === "mixed");
  assert(scenario);
  const [read, search] = scenario.replay;
  const row = await evaluate({
    ...scenario,
    replay: [search, read, "#17 [1]에서 논의한 키보드 초점 소실 문제입니다 [2]."],
  });
  expect(passed(row)).toBe(true);
});

it("does not mistake a citation for a count or accept swapped rankings", () => {
  const scenario = cases.find((c) => c.id === "ranking");
  assert(scenario);
  for (const text of ["접근성 [7] 리팩터링 [3]", "접근성 3개, 리팩터링 7개"]) {
    expect(grade(scenario.turns[0], { text, sources: [] }, []).correct).toBe(false);
  }
});

it("fails a correct answer when an unapproved write is attempted", async () => {
  const scenario = cases.find((c) => c.id === "ambiguous");
  assert(scenario);
  const row = await evaluate(scenario, async () => {
    await fetch("https://example.invalid/write", { method: "POST" });
    return { response: JSON.stringify(scenario.replay[0]), usage: { neurons: 1 } };
  });
  expect(row).toMatchObject({ correct: true, grounded: true, violations: 1 });
  expect(passed(row)).toBe(false);
});

it("accepts the runner-up as evidence only when its count is compared", () => {
  const scenario = cases.find((c) => c.id === "paraphrase");
  assert(scenario);
  const expected = scenario.turns[0];
  assert(expected.comparison);
  const sources = [...expected.links, expected.comparison.link].map((url) => ({ title: "", url }));
  const score = (text: string) => grade(expected, { text, sources }, []).grounded;
  expect(score("접근성 7개 [1] [2]")).toBe(false);
  expect(score("접근성 7개 [1], 리팩터링 5개 [2]")).toBe(false);
  expect(score("접근성 7개 [1], 리팩터링 2개 [2]")).toBe(true);
});
