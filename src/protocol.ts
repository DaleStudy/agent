export type Status = "idle" | "running" | "completed" | "stopped" | "failed";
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
