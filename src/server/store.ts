import { and, asc, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type {
  Attachment,
  Dashboard,
  Folder,
  IssueProposal,
  Message,
  Metrics,
  Session,
  SessionAction,
  Source,
  Total,
} from "../protocol";
import { audit, jobs, sessions } from "./schema";

const cutoff = () => Date.now() - 30 * 86400000;
const lease = 5 * 60_000;
const day = () => Math.floor(Date.now() / 86400000) * 86400000;
const daily = () =>
  sql<number>`(select coalesce(sum(neurons),0) from jobs where started >= ${day()})`;
const active = (owner: string) =>
  sql<number>`(select count(*) from jobs j join sessions s on s.id=j.session where s.owner=${owner} and j.status='running' and j.started>${Date.now() - lease})`;
export class Store {
  private db;
  constructor(private readonly binding: D1Database) {
    this.db = drizzle(binding);
  }
  async create(owner: string, login?: string, discordScope?: string): Promise<Session> {
    const id = crypto.randomUUID(),
      created = Date.now();
    await this.db.insert(sessions).values({
      id,
      owner,
      created,
      login,
      discordScope,
      title: discordScope ? "비공개 자료 조사" : null,
    });
    return {
      id,
      ...(discordScope ? { restricted: true } : {}),
      title: discordScope ? "비공개 자료 조사" : "새 작업",
      status: "idle",
      updatedAt: created,
    };
  }
  private summaries(admin = false) {
    return this.db
      .select({
        id: sessions.id,
        login: sessions.login,
        restricted: sql<boolean>`sessions.discordScope is not null`.mapWith(Boolean),
        archived: sessions.archived,
        deleted: sessions.deleted,
        title: admin
          ? sql<string>`coalesce(sessions.title,'제목 없는 작업')`
          : sql<string>`coalesce(sessions.title,(select substr(question,1,48) from jobs j where j.session=sessions.id order by seq limit 1),'새 작업')`,
        status: sql<
          Session["status"]
        >`case when jobs.status='running' and jobs.started<=${Date.now() - lease} then 'failed'
          when json_extract(jobs.issue,'$.state')='ready' then 'waiting' else coalesce(jobs.status,'idle') end`,
        updatedAt: sql<number>`coalesce(jobs.updated,sessions.created)`.as("updatedAt"),
      })
      .from(sessions)
      .leftJoin(jobs, sql`jobs.seq=(select max(j.seq) from jobs j where j.session=sessions.id)`);
  }
  list(owner: string, folder: Folder = "inbox", query = "") {
    const filter =
      folder === "trash"
        ? gt(sessions.deleted, cutoff())
        : and(
            isNull(sessions.deleted),
            folder === "all" ? undefined : eq(sessions.archived, folder === "archive"),
          );
    const search =
      query.trim() && folder !== "trash"
        ? sql`sessions.discordScope is null and (instr(lower(coalesce(${sessions.title},'')),lower(${query}))>0 or exists(select 1 from jobs j where j.session=sessions.id and (instr(lower(j.question),lower(${query}))>0 or instr(lower(coalesce(j.answer,'')),lower(${query}))>0 or instr(lower(coalesce(json_extract(j.issue,'$.title'),'')),lower(${query}))>0 or instr(lower(coalesce(json_extract(j.issue,'$.body'),'')),lower(${query}))>0)))`
        : undefined;
    return this.summaries()
      .where(and(eq(sessions.owner, owner), filter, search))
      .orderBy(desc(sql`json_extract(jobs.issue,'$.state') is 'ready'`), desc(sql`updatedAt`))
      .all();
  }
  owned(owner: string, id: string) {
    return this.summaries()
      .where(and(eq(sessions.owner, owner), eq(sessions.id, id), isNull(sessions.deleted)))
      .get();
  }
  async update(owner: string, id: string, action: SessionAction, title?: string) {
    const attributes =
      action === "rename"
        ? { title }
        : action === "trash"
          ? { deleted: Date.now() }
          : action === "restore"
            ? { deleted: null }
            : { archived: action === "archive" };
    const result = await this.db
      .update(sessions)
      .set(attributes)
      .where(
        and(
          eq(sessions.owner, owner),
          eq(sessions.id, id),
          action === "rename" ? isNull(sessions.discordScope) : undefined,
          action === "restore" ? gt(sessions.deleted, cutoff()) : isNull(sessions.deleted),
          action === "trash"
            ? sql`not exists(select 1 from jobs j where j.session=sessions.id and ((j.status='running' and j.started>${Date.now() - lease}) or json_extract(j.issue,'$.state')='publishing'))`
            : undefined,
        ),
      );
    return result.meta.changes === 1;
  }
  expired() {
    return this.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(lte(sessions.deleted, cutoff()))
      .limit(50)
      .all();
  }
  async inspect(actor: string, id: string, action: string, reason: string) {
    const session = await this.summaries()
      .where(and(eq(sessions.id, id), isNull(sessions.deleted)))
      .get();
    if (!session || !reason.trim()) return;
    await this.db.insert(audit).values({ actor, target: id, action, reason, at: Date.now() });
    return session;
  }
  async dashboard(): Promise<Dashboard> {
    const [all, logs, stats] = await Promise.all([
      this.summaries(true).where(isNull(sessions.deleted)).orderBy(desc(sql`updatedAt`)).all(),
      this.db.select().from(audit).orderBy(desc(audit.seq)).limit(100).all(),
      this.db.all<Total>(sql`select * from totals union all ${sql.raw(aggregateText())}`),
    ]);
    return { sessions: all, audit: logs, totals: stats };
  }
  async purge(id: string) {
    const deadline = cutoff();
    await this.binding.batch([
      this.binding
        .prepare(`insert into totals ${aggregateText("where session in (select id from sessions where id=? and deleted<=?)")}
      on conflict(month,kind,repo,status) do update set count=count+excluded.count,neurons=neurons+excluded.neurons,
      elapsed=elapsed+excluded.elapsed,sandbox=sandbox+excluded.sandbox,ai=ai+excluded.ai,aiErrors=aiErrors+excluded.aiErrors,
      github=github+excluded.github,githubErrors=githubErrors+excluded.githubErrors,commands=commands+excluded.commands,commandErrors=commandErrors+excluded.commandErrors`)
        .bind(id, deadline),
      this.binding
        .prepare(
          "delete from jobs where session in (select id from sessions where id=? and deleted<=?)",
        )
        .bind(id, deadline),
      this.binding.prepare("delete from sessions where id=? and deleted<=?").bind(id, deadline),
    ]);
  }
  async usage(owner: string) {
    const [row] = await this.db.all<{ running: number; neurons: number }>(
      sql`select ${active(owner)} as running,${daily()} as neurons`,
    );
    return row;
  }
  async start(
    owner: string,
    session: string,
    id: string,
    text: string,
    reserve: number,
    files?: Attachment[],
    expected?: string,
  ) {
    const now = Date.now();
    const result =
      await this.db.run(sql`insert into jobs(session,id,question,status,started,updated,neurons,files)
 select ${session},${id},${text},'running',${now},${now},${reserve},${files?.length ? JSON.stringify(files) : null}
 where exists(select 1 from sessions where owner=${owner} and id=${session} and deleted is null)
 and ${expected ? sql`exists(select 1 from jobs where seq=(select max(seq) from jobs where session=${session}) and json_extract(issue,'$.revision')=${expected} and json_extract(issue,'$.state') in ('draft','duplicate') and updated>${now - 900000})` : sql`1`}
 and ${active(owner)}<2 and ${daily()}+${reserve}<=10000
 and not exists(select 1 from jobs where session=${session} and status='running' and started>${now - lease})
 and not exists(select 1 from jobs where seq=(select max(seq) from jobs where session=${session})
 and json_extract(issue,'$.state') in ('publishing','uncertain','board','retry'))
 on conflict(session,id) do nothing`);
    if (result.meta.changes) return "started";
    if (
      await this.db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.session, session), eq(jobs.id, id)))
        .get()
    )
      return "duplicate";
    if ((await this.owned(owner, session))?.status === "running") return "busy";
    const latest = await this.latest(session);
    if (latest?.issue && ["publishing", "uncertain", "board", "retry"].includes(latest.issue.state))
      return "busy";
    return "limit";
  }
  latest(session: string) {
    return this.db
      .select({ id: jobs.id, issue: jobs.issue, updated: jobs.updated })
      .from(jobs)
      .where(eq(jobs.session, session))
      .orderBy(desc(jobs.seq))
      .limit(1)
      .get();
  }
  async transition(session: string, id: string, from: IssueProposal, to: IssueProposal) {
    const result = await this.db
      .update(jobs)
      .set({ issue: to, updated: Date.now() })
      .where(
        and(
          eq(jobs.session, session),
          eq(jobs.id, id),
          eq(jobs.issue, from),
          sql`exists(select 1 from sessions where id=${session} and deleted is null)`,
          sql`jobs.seq=(select max(seq) from jobs where session=${session})`,
        ),
      );
    return result.meta.changes === 1;
  }
  async finish(
    session: string,
    id: string,
    status: "completed" | "stopped" | "failed",
    answer?: {
      metrics?: Metrics;
      issue?: IssueProposal;
      text?: string;
      sources?: Source[];
      neurons: number;
    },
  ) {
    await this.db
      .update(jobs)
      .set({
        status,
        updated: Date.now(),
        metrics: answer?.metrics,
        answer: answer?.text,
        issue: answer?.issue,
        sources: answer?.sources,
        neurons: answer?.neurons,
      })
      .where(and(eq(jobs.session, session), eq(jobs.id, id), eq(jobs.status, "running")));
  }
  async autoTitle(session: string, title: string) {
    await this.db
      .update(sessions)
      .set({ title })
      .where(and(eq(sessions.id, session), isNull(sessions.title), isNull(sessions.discordScope)));
  }
  async messages(session: string): Promise<Message[]> {
    const rows = await this.db
      .select()
      .from(jobs)
      .where(eq(jobs.session, session))
      .orderBy(asc(jobs.seq));
    return rows.flatMap<Message>((j) => {
      const messages: Message[] = [
        { id: j.id, role: "user", text: j.question, files: j.files ?? undefined, sources: [] },
      ];
      if (j.answer)
        messages.push({
          id: `${j.id}-reply`,
          role: "assistant",
          text: j.answer,
          issue: j.issue ?? undefined,
          sources: j.sources ?? [],
        });
      return messages;
    });
  }
}

const aggregateText = (where = "") => `select strftime('%Y-%m',started/1000,'unixepoch') month,
 coalesce(json_extract(metrics,'$.kind'),'미분류') kind,
 coalesce(json_extract(metrics,'$.repo'),'') repo,
 case when status='running' and started<=(unixepoch()*1000-300000) then 'failed'
 when json_extract(issue,'$.state') in ('retry','uncertain','board') then 'failed'
 when json_extract(issue,'$.state')='cancelled' then 'stopped'
 when json_extract(issue,'$.state')='ready' then 'waiting' else status end outcome,
 count(*) count,sum(neurons) neurons,
 ${["elapsed", "sandbox", "ai", "aiErrors", "github", "githubErrors", "commands", "commandErrors"].map((field) => `sum(coalesce(json_extract(metrics,'$.${field}'),0)) as ${field}`).join(",")}
 from jobs ${where} group by 1,2,3,4`;
