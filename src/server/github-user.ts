export type Account = { token: string; login: string; id: string };
export type Send = (path: string, data?: unknown, method?: "PUT") => Promise<Response>;
const pause = (attempt: number) =>
  new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));

export class Rejected extends Error {}
export async function retry<T>(run: () => Promise<T>) {
  for (let n = 0; ; n++) {
    try {
      return await run();
    } catch (error) {
      if (n === 2 || error instanceof Rejected) throw error;
      await pause(n);
    }
  }
}
export function githubAs(user: Pick<Account, "token">, signal?: AbortSignal): Send {
  return (path, data, method) =>
    fetch(`https://api.github.com/${path}`, {
      method: method ?? (data ? "POST" : "GET"),
      redirect: "manual",
      cache: "no-store",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
        : AbortSignal.timeout(8000),
      headers: {
        "User-Agent": "DaleStudy-agent",
        Authorization: `Bearer ${user.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: data ? JSON.stringify(data) : undefined,
    });
}
export function graphClient(send: Send) {
  return async function graphql<T>(query: string, variables: Record<string, unknown>) {
    const response = await send("graphql", { query, variables });
    if (!response.ok && response.status < 500 && response.status !== 429) throw new Rejected();
    const { data, errors } = await response.json<{ data: T; errors?: { type: string }[] }>();
    if (errors?.some((e) => ["FORBIDDEN", "NOT_FOUND", "UNPROCESSABLE"].includes(e.type)))
      throw new Rejected();
    if (!response.ok || !data || errors?.length) throw new Error();
    return data;
  };
}
