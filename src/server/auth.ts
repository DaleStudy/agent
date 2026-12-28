export interface AuthEnv {
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  SESSION_SECRET: string;
}

const oauth = "__Host-oauth";
const session = "__Host-session";
const maxSessionAge = 8 * 60 * 60;
const encoder = new TextEncoder();

function cookie(name: string, value = "", age = 0) {
  return `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${age}`;
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function key(env: AuthEnv) {
  const raw = Uint8Array.from(atob(env.SESSION_SECRET), (c) => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error("Invalid session key");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(env: AuthEnv, origin: string, name: string, value: string, age: number) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = JSON.stringify({ value, expires: Date.now() + age * 1000 });
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(origin + name) },
    await key(env),
    encoder.encode(payload),
  );
  return cookie(name, btoa(String.fromCharCode(...iv, ...new Uint8Array(encrypted))), age);
}

async function unseal(request: Request, env: AuthEnv, name: string): Promise<string | null> {
  const part = request.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((item) => item.startsWith(`${name}=`));
  if (!part) return null;
  const data = Uint8Array.from(atob(part.slice(name.length + 1)), (c) => c.charCodeAt(0));
  const origin = new URL(request.url).origin;
  const payload = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: data.slice(0, 12), additionalData: encoder.encode(origin + name) },
    await key(env),
    data.slice(12),
  );
  const { value, expires } = JSON.parse(new TextDecoder().decode(payload));
  return expires > Date.now() ? value : null;
}

async function maintainer(token: string) {
  const options = {
    cache: "no-store",
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "dalestudy-agent",
    },
  } as const;
  const profile = await fetch("https://api.github.com/user", options);
  if (!profile.ok) return null;
  const { id, login } = (await profile.json()) as { id: number; login: string };
  if (!Number.isSafeInteger(id) || id <= 0 || typeof login !== "string" || !login) return null;
  const membership = await fetch(
    `https://api.github.com/orgs/DaleStudy/teams/maintainer/memberships/${encodeURIComponent(login)}`,
    options,
  );
  if (!membership.ok) return null;
  const { state } = (await membership.json()) as { state: string };
  return state === "active" ? { id: String(id), login } : null;
}

export interface PublicRepo {
  name: string;
  private: boolean;
  owner: { login: string };
  default_branch: string;
  description?: string | null;
  archived?: boolean;
  has_issues?: boolean;
}
export interface Identity {
  id: string;
  login: string;
  admin?: boolean;
  catalog?: PublicRepo[];
}
export const catalogPath = "orgs/DaleStudy/repos?type=public&per_page=100";
async function publicRepos(token: string) {
  const response = await fetch(`https://api.github.com/${catalogPath}`, {
    redirect: "manual",
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, "User-Agent": "dalestudy-agent" },
  });
  if (!response.ok) return;
  const repos = await response.json<PublicRepo[]>();
  return repos
    .filter((r) => r.private === false && r.owner.login === "DaleStudy")
    .map(({ name, default_branch, description, archived, has_issues }) => ({
      archived,
      has_issues,
      name,
      default_branch,
      description,
      private: false,
      owner: { login: "DaleStudy" },
    }));
}

export async function authenticate(
  request: Request,
  env: AuthEnv,
  role = false,
  catalog = false,
): Promise<Identity | null> {
  try {
    const token = await unseal(request, env, session);
    if (!token) return null;
    const user = await maintainer(token);
    if (user && catalog)
      return { ...user, catalog: await publicRepos(token).catch(() => undefined) };
    if (!user || !role) return user;
    const membership = await fetch("https://api.github.com/user/memberships/orgs/DaleStudy", {
      redirect: "manual",
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}`, "User-Agent": "dalestudy-agent" },
    }).catch(() => null);
    if (!membership?.ok) return user;
    const org = await membership.json<{ role: string; state: string }>();
    return { ...user, admin: org.state === "active" && org.role === "admin" };
  } catch {
    return null;
  }
}

function redirect(location: string, ...cookies: string[]) {
  const headers = new Headers({
    location,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  for (const item of cookies) headers.append("Set-Cookie", item);
  return new Response(null, { status: 303, headers });
}

interface LoginTarget {
  callbackUrl: string;
  statePrefix: string;
}

async function login(origin: string, env: AuthEnv, target: LoginTarget) {
  const state = target.statePrefix + base64url(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(verifier));
  const params = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: target.callbackUrl,
    state,
    code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: "S256",
  });
  return redirect(
    `https://github.com/login/oauth/authorize?${params}`,
    await seal(env, origin, oauth, `${state}.${verifier}`, 600),
  );
}

async function callback(request: Request, env: AuthEnv, target: LoginTarget) {
  const { origin, searchParams: params } = new URL(request.url);
  const code = params.get("code");
  const [state, verifier] = ((await unseal(request, env, oauth)) ?? "").split(".");
  if (!code || !verifier || params.get("state") !== state) return denied();
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    redirect: "manual",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      code_verifier: verifier,
      redirect_uri: target.callbackUrl,
    }),
  });
  if (!response.ok) return denied();
  const { access_token: token, expires_in } = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
  };
  if (typeof token !== "string" || !token || !(await maintainer(token))) return denied();
  const age = Math.min(expires_in ?? maxSessionAge, maxSessionAge);
  if (!Number.isSafeInteger(age) || age <= 0) return denied();
  return redirect("/", cookie(oauth), await seal(env, origin, session, token, age));
}

export async function authRoute(
  request: Request,
  env: AuthEnv,
  target: LoginTarget = {
    callbackUrl: new URL("/auth/callback", request.url).href,
    statePrefix: "",
  },
): Promise<Response> {
  const { origin, pathname } = new URL(request.url);
  if (pathname === "/auth/logout" && request.method === "POST") {
    return redirect("/", cookie(session), cookie(oauth));
  }
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.SESSION_SECRET) {
    return new Response("GitHub 로그인을 설정해 주세요.", { status: 503 });
  }
  try {
    if (request.method === "GET" && pathname === "/auth/login")
      return await login(origin, env, target);
    if (request.method === "GET" && pathname === "/auth/callback")
      return await callback(request, env, target);
    return new Response(null, { status: 404 });
  } catch {
    return denied();
  }
}

function denied() {
  return new Response("달레 스터디 운영진 권한을 확인할 수 없습니다. 다시 로그인해 주세요.", {
    status: 403,
    headers: { "Cache-Control": "no-store", "Set-Cookie": cookie(oauth) },
  });
}

export function issueToken(request: Request, env: AuthEnv) {
  return unseal(request, env, session);
}
