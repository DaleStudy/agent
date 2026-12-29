import { Agent, type FiberRecoveryContext } from "agents";
import { MAX_NEURONS, type Release } from "../protocol";
import { type AuthEnv, issueToken, type PublicRepo } from "./auth";
import { previewRead } from "./discord-preview";
import { DiscordScope } from "./discord-scope";
import { fileKey, materials, type Upload } from "./files";
import { githubAs } from "./github-user";
import { classify, metrics, titleFor } from "./metrics";
import { publicRead } from "./public-read";
import { research } from "./research";
import type { Sandbox } from "./sandbox";
import { Store } from "./store";
import { TaskError } from "./task-error";

export class ResearchSession extends Agent<
  {
    DB: D1Database;
    DISCORD?: Fetcher;
    DISCORD_READ?: Fetcher;
    DISCORD_CLIENT_ID?: string;
    DISCORD_RESEARCH_CHANNEL?: string;
    AI: Ai;
    SANDBOX: DurableObjectNamespace<Sandbox>;
    PATCHES: R2Bucket;
  } & ((AuthEnv & { PREVIEW?: undefined }) | { PREVIEW: "true"; LOGIN: Fetcher })
> {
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
  async historyByJob() {
    const rows = this.sql<{ job: string; label: string }>`select job,label from steps order by seq`;
    const grouped: Record<string, string[]> = {};
    for (const row of rows) {
      grouped[row.job] ??= [];
      grouped[row.job].push(row.label);
    }
    return grouped;
  }
  async steps() {
    return this.sql<{ label: string }>`select label from steps order by seq`.map(
      (row) => row.label,
    );
  }
  async ask(
    owner: string,
    id: string,
    text: string,
    uploads: Upload[] = [],
    retryOf?: string,
    catalog?: PublicRepo[],
    login?: { origin: string; cookie: string },
    release?: Release,
  ) {
    const session = await this.store.owned(owner, this.name);
    if (!session || (release && !session.restricted)) return "busy";
    const previous = retryOf ? (await this.store.messages(this.name)).at(-1) : undefined;
    const files =
      previous?.id === retryOf && previous?.role === "user" && previous.text === text
        ? previous.files
        : uploads.map((f) => f.meta);
    const status = await this.store.start(
      owner,
      this.name,
      id,
      text,
      MAX_NEURONS,
      files,
      release?.revision,
    );
    if (status !== "started") return status;
    const controller = new AbortController();
    this.active = controller;
    this.record(id, "조사 시작");
    this.ctx.waitUntil(
      this.runFiber(id, async ({ signal }) => {
        let neurons = 0;
        const stats = metrics();
        const started = Date.now();
        const combined = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(180000)]);
        const scope = session.restricted
          ? new DiscordScope(this.env, this.name, owner, combined, login)
          : undefined;
        try {
          if (release) await scope?.check();
          for (const { meta, bytes } of uploads) {
            await this.env.PATCHES.put(fileKey(this.name, meta.id), bytes, {
              httpMetadata: { contentType: meta.type },
            });
          }
          const messages = await this.store.messages(this.name);
          const boundary = messages.findLastIndex(
            (m) =>
              m.role === "assistant" &&
              (!m.issue ||
                !["draft", "choose", "missing", "duplicate", "ready"].includes(m.issue.state)),
          );
          const refs = files?.length
            ? files
            : messages.slice(boundary + 1, -1).findLast((m) => m.files?.length)?.files;
          const attachments = refs?.length
            ? await materials(this.env.PATCHES, this.name, refs)
            : undefined;
          const env = this.env;
          const answer = await research(
            this.env.AI,
            messages,
            (label) => {
              if (!scope) this.record(id, label);
            },
            combined,
            (usage) => {
              neurons = usage;
            },
            this.env.PREVIEW === "true",
            {
              session: this.name,
              bucket: this.env.PATCHES,
              open: () => {
                const sandbox = this.env.SANDBOX.getByName(
                  `${this.name}/${id}/${crypto.randomUUID()}`,
                );
                const begin = Date.now();
                return {
                  async run(input: string) {
                    if (scope) {
                      combined.throwIfAborted();
                      await scope.check();
                    }
                    stats.commands++;
                    try {
                      const output = await sandbox.run(input);
                      const result = JSON.parse(output);
                      if (result.error || result.passed === false) stats.commandErrors++;
                      return output;
                    } catch (error) {
                      stats.commandErrors++;
                      throw error;
                    }
                  },
                  async close() {
                    stats.sandbox += Date.now() - begin;
                    await sandbox.close();
                  },
                };
              },
              record: (sha, patch, elapsed) => {
                this
                  .sql`insert into patches(job,sha,patch,elapsed) values (${id},${sha},${patch},${elapsed})`;
              },
            },
            attachments,
            stats,
            {
              catalog,
              scope,
              release,
              discordRead:
                env.PREVIEW === "true" && env.DISCORD_READ && login
                  ? previewRead(env.DISCORD_READ, login, combined).access
                  : undefined,
              discordToken: this.env.PREVIEW === "true" ? undefined : this.env.DISCORD,
              githubRead:
                login && env.PREVIEW !== "true"
                  ? async (path, data) => {
                      const token = await issueToken(
                        new Request(login.origin, { headers: { Cookie: login.cookie } }),
                        env,
                      );
                      if (!token) throw new TaskError("다시 로그인해 주세요.");
                      return githubAs({ token }, combined)(path, data);
                    }
                  : undefined,
              fallback: login
                ? (path: string) => {
                    const url = new URL("/public-read", login.origin);
                    url.searchParams.set("path", path);
                    const request = new Request(url, {
                      headers: { Cookie: login.cookie },
                      signal: combined,
                      redirect: "manual",
                    });
                    return this.env.PREVIEW === "true"
                      ? this.env.LOGIN.fetch(request)
                      : publicRead(request, this.env);
                  }
                : undefined,
            },
          );
          combined.throwIfAborted();
          if (release) await scope?.check();
          if (scope) stats.kind = "Discord 조회";
          else classify(stats, answer.issue);
          neurons = answer.neurons;
          if (!scope && messages.length === 1 && this.env.AI && neurons < MAX_NEURONS - 50) {
            const generated = await titleFor(this.env.AI, text, combined, stats);
            if (generated?.title) await this.store.autoTitle(this.name, generated.title);
            if (generated)
              neurons =
                generated.cost === undefined ? MAX_NEURONS : Math.ceil(neurons + generated.cost);
          }
          combined.throwIfAborted();
          stats.elapsed = Date.now() - started;
          await this.store.finish(this.name, id, "completed", {
            ...answer,
            neurons,
            metrics: stats,
          });
          this.record(id, "답변 완료");
        } catch (error) {
          const stopped = controller.signal.aborted;
          stats.elapsed = Date.now() - started;
          await this.store.finish(this.name, id, stopped ? "stopped" : "failed", {
            neurons,
            metrics: stats,
          });
          const reason = !scope && error instanceof TaskError ? error.message : "조사 실패";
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
