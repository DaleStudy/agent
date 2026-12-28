import { Agent, type FiberRecoveryContext } from "agents";
import { MAX_NEURONS } from "../protocol";
import { research } from "./research";
import type { Sandbox } from "./sandbox";
import { Store } from "./store";
import { TaskError } from "./task-error";

export class ResearchSession extends Agent<{
  DB: D1Database;
  AI: Ai;
  SANDBOX: DurableObjectNamespace<Sandbox>;
  PATCHES: R2Bucket;
  PREVIEW?: "true";
}> {
  private active?: AbortController;
  private get store() {
    return new Store(this.env.DB);
  }
  shouldConnectionBeReadonly() {
    return true;
  }
  shouldSendProtocolMessages() {
    return false;
  }
  onStart() {
    this
      .sql`create table if not exists steps(seq integer primary key, job text not null, label text not null)`;
    this
      .sql`create table if not exists patches(job text primary key, sha text not null, patch text not null, elapsed integer not null)`;
  }
  private record(job: string, label: string) {
    this.sql`insert into steps(job,label) values (${job},${label})`;
    this.broadcast("changed");
  }
  async issueChanged(job: string, label: string) {
    this.record(job, label);
  }
  async steps() {
    return this.sql<{ label: string }>`select label from steps order by seq`.map(
      (row) => row.label,
    );
  }
  async ask(owner: string, id: string, text: string) {
    const status = await this.store.start(owner, this.name, id, text, MAX_NEURONS);
    if (status !== "started") return status;
    const controller = new AbortController();
    this.active = controller;
    this.record(id, "조사 시작");
    this.ctx.waitUntil(
      this.runFiber(id, async ({ signal }) => {
        let neurons = 0;
        const combined = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(180000)]);
        try {
          const messages = await this.store.messages(this.name);
          const answer = await research(
            this.env.AI,
            messages,
            (label) => this.record(id, label),
            combined,
            (usage) => {
              neurons = usage;
            },
            this.env.PREVIEW === "true",
            {
              session: this.name,
              bucket: this.env.PATCHES,
              open: () => this.env.SANDBOX.getByName(`${this.name}/${id}/${crypto.randomUUID()}`),
              record: (sha, patch, elapsed) => {
                this
                  .sql`insert into patches(job,sha,patch,elapsed) values (${id},${sha},${patch},${elapsed})`;
              },
            },
          );
          combined.throwIfAborted();
          await this.store.finish(this.name, id, "completed", answer);
          this.record(id, "답변 완료");
        } catch (error) {
          const stopped = controller.signal.aborted;
          await this.store.finish(this.name, id, stopped ? "stopped" : "failed", { neurons });
          const reason = error instanceof TaskError ? error.message : "조사 실패";
          this.record(id, stopped ? "조사 중단" : reason);
        } finally {
          if (this.active === controller) this.active = undefined;
        }
      }),
    );
    return status;
  }
  async stop() {
    this.active?.abort();
  }
  async onFiberRecovered({ name }: FiberRecoveryContext) {
    await this.store.finish(this.name, name, "failed");
    this.broadcast("changed");
  }
}
