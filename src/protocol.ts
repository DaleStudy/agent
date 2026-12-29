export type Status = "idle" | "waiting" | "running" | "completed" | "stopped" | "failed";
export interface Session {
  restricted?: boolean;
  archived?: boolean;
  deleted?: number | null;
  id: string;
  title: string;
  status: Status;
  updatedAt: number;
}
export interface Overview {
  admin?: boolean;
  discord?: boolean;
  discordAccount?: string;
  canLink?: boolean;
  canResearch?: boolean;
  liveLink?: boolean;
  liveDiscord?: boolean;
  login: string;
  sessions: Session[];
  running: number;
  neurons: number;
  preview: boolean;
}
export interface Source {
  simulated?: boolean;
  title: string;
  url: string;
}
export interface Message {
  files?: Attachment[];
  id: string;
  issue?: IssueProposal;
  role: "user" | "assistant";
  text: string;
  sources: Source[];
}
export interface Detail {
  locked?: boolean;
  session: Session;
  messages: Message[];
  history?: Record<string, string[]>;
  steps: string[];
  error: string | null;
}
export const MAX_NEURONS = 1500;

export type IssueState =
  | "choose"
  | "duplicate"
  | "missing"
  | "draft"
  | "ready"
  | "cancelled"
  | "publishing"
  | "uncertain"
  | "retry"
  | "board"
  | "published";
export const discordGuild = "775115965964222492";
type DiscordOriginal = { id: string; content: string; edited?: string | null };
export type DiscordTarget = {
  action?:
    | { kind: "reaction"; original: DiscordOriginal; emoji: string }
    | { kind: "thread"; type: number; title: string; original?: DiscordOriginal };
  archived?: boolean;
  channel: string;
  name: string;
  reply?: string;
  sent?: string;
};
export function discordLink(channel: string, message?: string) {
  return `https://discord.com/channels/${discordGuild}/${channel}${message ? `/${message}` : ""}`;
}
export type Operation = "invite" | "role" | "reply" | "reaction";
export interface BatchStep {
  kind: Operation;
  value?: string;
  state: "available" | "excluded" | "ready" | "running" | "done" | "failed" | "held" | "unknown";
  note?: string;
  by?: string;
  at?: number;
  sent?: string;
  nonce?: string;
}
export interface AccessSnapshot {
  login: string;
  githubId: number;
  teamId: number;
  team: string;
  roleId: string;
  discordId: string;
  member: "active" | "pending" | "none";
  hasRole: boolean;
  roleName: string;
  eligible: boolean;
}
export interface BatchRow {
  original?: string;
  channel: string;
  message: string;
  account?: AccessSnapshot;
  problem?: string;
  steps: BatchStep[];
}
export interface BatchChoice {
  message: string;
  operations: Operation[];
  confirmed?: boolean;
}
export type ReleaseChoice = {
  repo: string;
  kind: "pr" | "issue";
  selected: number[];
  revision: string;
};
export type Release = {
  repo: string;
  kind: "issue" | "pr";
  facts: string[];
  revision: string;
  duplicate?: boolean;
};
export interface IssueProposal {
  facts?: string[];
  batch?: BatchRow[];
  reviewer?: string;
  discord?: DiscordTarget;
  discordSummary?: string;
  pull?: Pull;
  changes?: Change[];
  revision?: string;
  state: IssueState;
  request: string;
  draftOnly: boolean;
  repo: string;
  board: boolean;
  title?: string;
  body?: string;
  form?: string;
  marker?: string;
  result?: { number: number; node: string };
  simulated?: boolean;
  problem?: string;
}
export type IssueAction = "review" | "revise" | "approve" | "cancel" | "retry" | "check";

export function issueBody(issue: IssueProposal) {
  return `${issue.body}\n\n<!-- dalestudy-agent:${issue.marker} -->`;
}

export const closeReasons = {
  COMPLETED: "Completed",
  NOT_PLANNED: "Not planned",
  DUPLICATE: "Duplicate",
} as const;
export type CloseReason = keyof typeof closeReasons;
export type Patch =
  | { kind: "edit"; title: string; body: string }
  | { kind: "comment"; comment: string }
  | { kind: "close"; reason: CloseReason; duplicate?: number; comment: string }
  | { kind: "reopen" };
export interface Change {
  repo: string;
  number: number;
  node: string;
  title: string;
  body: string;
  updated: string;
  state: "open" | "closed";
  reason: CloseReason | null;
  why: string;
  patch: Patch;
  selected: boolean;
  done?: boolean;
  commented?: string;
  problem?: string;
  pending?: { step: "comment" | "change"; last?: string };
}
export interface Choice {
  index: number;
  patch: Patch;
}
export function issueUrl(item: Pick<Change, "repo" | "number">) {
  return `https://github.com/DaleStudy/${item.repo}/issues/${item.number}`;
}

export function defaultComment(reason: CloseReason, duplicate?: number) {
  if (reason === "COMPLETED") return "요청한 작업이 완료되어 이슈를 닫습니다.";
  if (reason === "DUPLICATE")
    return duplicate
      ? `#${duplicate} 이슈와 중복되어 닫습니다. 해당 이슈에서 논의를 이어가 주세요.`
      : "원본 이슈에서 논의를 이어가기 위해 닫습니다.";
  return "현재 진행 계획이 없어 이슈를 닫습니다. 다시 진행할 계획이 생기면 알려 주세요.";
}

export interface Pull {
  base: string;
  branch: string;
  sha: string;
  patch: string;
  diff: string;
  files: number;
  lines: number;
  test: { passed: boolean; output: string };
  number?: number;
  head?: string;
  followup: boolean;
}

export type Folder = "inbox" | "archive" | "all" | "trash";
export type SessionAction = "rename" | "archive" | "unarchive" | "trash" | "restore";
export const textFileName = /\.(txt|md|log|json|csv|yaml|yml|ts|js|py|css|html)$/i;
export type Attachment = { id: string; name: string; type: string; size: number };
export const kinds = [
  "저장소 조사",
  "Discord 조회",
  "Discord 게시",
  "일괄 변경",
  "이슈 작성",
  "이슈 관리",
  "PR 생성",
  "PR 수정",
  "미분류",
] as const;
export type Kind = (typeof kinds)[number];
export type Metrics = {
  kind: Kind;
  repo: string;
  elapsed: number;
  sandbox: number;
  ai: number;
  aiErrors: number;
  github: number;
  githubErrors: number;
  commands: number;
  commandErrors: number;
};
export type Total = Metrics & { month: string; status: string; count: number; neurons: number };
export type Dashboard = {
  sessions: (Session & { login: string | null })[];
  totals: Total[];
  audit: { actor: string; target: string; at: number; reason: string; action: string }[];
};
