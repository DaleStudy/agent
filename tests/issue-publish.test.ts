import { afterEach, expect, it, vi } from "vitest";
import type { IssueProposal } from "../src/protocol";
import { publish } from "../src/server/issue-publish";

const issue: IssueProposal = {
  state: "ready",
  repo: "coffee",
  draftOnly: false,
  board: false,
  request: "신청",
  title: "신청 안내",
  body: "모바일 개선",
  marker: crypto.randomUUID(),
};
const account = { login: "requester", id: "42", token: "user-access" };
const info = { private: false, full_name: "DaleStudy/coffee", has_issues: true, archived: false };
const created = {
  number: 15,
  node_id: "I_15",
  title: issue.title,
  body: `${issue.body}\n\n<!-- dalestudy-agent:${issue.marker} -->`,
  user: { id: 42 },
};
afterEach(() => vi.unstubAllGlobals());
function mock(...responses: unknown[]) {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    const response = responses.shift();
    if (response instanceof Error) throw response;
    if (response instanceof Response) return response;
    return Response.json(response);
  });
  return requests;
}
it("recovers a lost creation response as the requester without a second POST", async () => {
  const calls = mock(info, new Error("timeout"), [created]);
  const result = await publish(issue, account);
  expect(result).toMatchObject({ state: "published", result: { number: 15, node: "I_15" } });
  expect(calls.filter((r) => r.method === "POST")).toHaveLength(1);
  expect(calls[1].headers.get("authorization")).toBe("Bearer user-access");
  expect(await calls[1].json()).toEqual({ title: issue.title, body: created.body });
  expect(calls[2].url).toContain("creator=requester");
});
it("keeps an unresolved write read-only on manual recheck", async () => {
  const calls = mock(info, new Response(null, { status: 502 }), [], [], [], info, [], [], []);
  const uncertain = await publish(issue, account);
  expect(uncertain.state).toBe("uncertain");
  expect((await publish(uncertain, account)).state).toBe("uncertain");
  expect(calls.filter((r) => r.method === "POST")).toHaveLength(1);
});
it("never writes to a private or redirected target", async () => {
  const calls = mock({ ...info, private: true }, new Response(null, { status: 301 }));
  for (let i = 0; i < 2; i++) expect((await publish(issue, account)).state).toBe("retry");
  expect(calls.map((r) => r.method)).toEqual(["GET", "GET"]);
});

const board = {
  id: "P28",
  viewerCanUpdate: true,
  field: { id: "F", options: [{ id: "backlog-id", name: "Backlog" }] },
};
function project(items: unknown[] = []) {
  return { data: { organization: { projectV2: board }, node: { projectItems: { nodes: items } } } };
}
it("retries only unfinished board steps, reusing the existing issue and item", async () => {
  const item = { id: "item", project: { id: "P28" }, fieldValueByName: null };
  const calls = mock(
    info,
    Response.json(created, { status: 201 }),
    project(),
    { data: { addProjectV2ItemById: { item } } },
    { errors: [{ type: "FORBIDDEN" }] },
    info,
    project([item]),
    { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item" } } } },
  );
  const pending = await publish({ ...issue, board: true }, account);
  expect(pending).toMatchObject({ state: "board", result: { number: 15 } });
  expect((await publish(pending, account)).state).toBe("published");
  const changes = await Promise.all(
    calls
      .filter((r) => r.url.endsWith("/graphql"))
      .map((r) => r.json<{ query: string; variables: Record<string, string> }>()),
  );
  expect(changes.filter((c) => c.query.includes("addProjectV2ItemById"))).toHaveLength(1);
  expect(changes.at(-1)?.variables).toMatchObject({
    project: "P28",
    item: "item",
    field: "F",
    option: "backlog-id",
  });
  expect(calls.filter((r) => r.url.endsWith("/issues"))).toHaveLength(1);
});

it("retries safe transient failures at most twice and stops after a permanent denial", async () => {
  const unavailable = () => new Response(null, { status: 503 });
  const calls = mock(
    unavailable(),
    unavailable(),
    unavailable(),
    info,
    new Response(null, { status: 403 }),
  );
  const failed = await publish(issue, account);
  expect(failed.state).toBe("retry");
  expect(calls).toHaveLength(3);
  expect((await publish(failed, account)).state).toBe("retry");
  expect(calls.filter((r) => r.method === "POST")).toHaveLength(1);
});

it("does not repeat the issue write when a rate-limited request has already landed", async () => {
  const calls = mock(info, new Response(null, { status: 429 }), [created]);
  expect((await publish(issue, account)).result?.number).toBe(15);
  expect(calls.filter((r) => r.method === "POST")).toHaveLength(1);
});
