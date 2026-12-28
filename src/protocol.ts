export type Status = "idle" | "waiting" | "running" | "completed" | "stopped" | "failed";
export interface Session {
  id: string;
  title: string;
  status: Status;
  updatedAt: number;
}
export interface Overview {
  login: string;
  sessions: Session[];
  running: number;
  neurons: number;
  preview: boolean;
}
export interface Source {
  title: string;
  url: string;
}
export interface Message {
  id: string;
  issue?: IssueProposal;
  role: "user" | "assistant";
  text: string;
  sources: Source[];
}
export interface Detail {
  session: Session;
  messages: Message[];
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
export interface IssueProposal {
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
export type IssueAction = "approve" | "cancel" | "retry" | "check";

export function issueBody(issue: IssueProposal) {
  return `${issue.body}\n\n<!-- dalestudy-agent:${issue.marker} -->`;
}
