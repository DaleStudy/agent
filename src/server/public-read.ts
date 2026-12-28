import { type AuthEnv, authenticate, issueToken } from "./auth";

const repoPath =
  /^repos\/DaleStudy\/([\w.-]+)\/(?:issues(?:\/\d+(?:\/comments)?)?|pulls\/\d+\/(?:reviews|comments)|git\/trees\/[\w.-]+)$/;
const searchScope =
  /^(?:repo:DaleStudy\/([\w.-]+)|org:DaleStudy) is:issue (?:in:title(?:,body,comments)? |is:open archived:false updated:<=\d{4}-\d\d-\d\d )[\p{L}\p{N} -]*$/u;

export async function publicRead(request: Request, env: AuthEnv) {
  const denied = () => new Response(null, { status: 403 });
  const path = new URL(request.url).searchParams.get("path") ?? "";
  if (request.method !== "GET" || !path || path.length > 512) return denied();
  const [route, query] = path.split("?");
  const params = new URLSearchParams(query);
  const search = route === "search/issues";
  const match = search ? searchScope.exec(params.get("q") ?? "") : repoPath.exec(route);
  if (!match || route.split("/").some((part) => part === "." || part === "..")) return denied();
  const user = await authenticate(request, env, false, true);
  if (!user?.catalog || (match[1] && !user.catalog.some((r) => r.name === match[1])))
    return denied();
  const token = await issueToken(request, env);
  if (!token) return denied();
  const url = new URL(`https://api.github.com/${route}`);
  if (search) url.searchParams.set("q", `${match[0]} is:public`);
  for (const key of ["per_page", "sort", "order", "state", "recursive"]) {
    const value = params.get(key);
    if (value) url.searchParams.set(key, value);
  }
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, "User-Agent": "DaleStudy-agent" },
    redirect: "manual",
    cache: "no-store",
    signal: request.signal,
  });
  return new Response(res.ok ? res.body : null, {
    status: res.status,
    headers: { "Cache-Control": "no-store", "Content-Type": "application/json" },
  });
}
