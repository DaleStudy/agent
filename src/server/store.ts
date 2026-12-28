import { and, asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { IssueProposal, Message, Session, Source } from "../protocol";
import { jobs, sessions } from "./schema";

const lease = 5 * 60_000;
const day = () => Math.floor(Date.now() / 86400000) * 86400000;
const daily = () =>
  sql<number>`(select coalesce(sum(neurons),0) from jobs where started >= ${day()})`;
const active = (owner: string) =>
  sql<number>`(select count(*) from jobs j join sessions s on s.id=j.session where s.owner=${owner} and j.status='running' and j.started>${Date.now() - lease})`;
export class Store {
  private db;
  constructor(db: D1Database) {
    this.db = drizzle(db);
  }
  async create(owner: string): Promise<Session> {
    const id = crypto.randomUUID(),
      created = Date.now();
    await this.db.insert(sessions).values({ id, owner, created });
    return { id, title: "새 작업", status: "idle", updatedAt: created };
  }
  private summaries() {
    return this.db
      .select({
        id: sessions.id,
        title: sql<string>`coalesce((select substr(question,1,48) from jobs j where j.session=sessions.id order by seq limit 1),'새 작업')`,
        status: sql<
          Session["status"]
        >`case when jobs.status='running' and jobs.started<=${Date.now() - lease} then 'failed'
          when json_extract(jobs.issue,'$.state')='ready' then 'waiting' else coalesce(jobs.status,'idle') end`,
        updatedAt: sql<number>`coalesce(jobs.updated,sessions.created)`.as("updatedAt"),
      })
      .from(sessions)
      .leftJoin(jobs, sql`jobs.seq=(select max(j.seq) from jobs j where j.session=sessions.id)`);
  }
  list(owner: string) {
    return this.summaries()
      .where(eq(sessions.owner, owner))
      .orderBy(desc(sql`json_extract(jobs.issue,'$.state') is 'ready'`), desc(sql`updatedAt`))
      .all();
  }
  owned(owner: string, id: string) {
    return this.summaries()
      .where(and(eq(sessions.owner, owner), eq(sessions.id, id)))
      .get();
  }
  async usage(owner: string) {
    const [row] = await this.db.all<{ running: number; neurons: number }>(
      sql`select ${active(owner)} as running,${daily()} as neurons`,
    );
    return row;
  }
  async start(owner: string, session: string, id: string, text: string, reserve: number) {
    const now = Date.now();
    const result =
      await this.db.run(sql`insert into jobs(session,id,question,status,started,updated,neurons)
 select ${session},${id},${text},'running',${now},${now},${reserve}
 where exists(select 1 from sessions where owner=${owner} and id=${session})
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
          sql`jobs.seq=(select max(seq) from jobs where session=${session})`,
        ),
      );
    return result.meta.changes === 1;
  }
  async finish(
    session: string,
    id: string,
    status: "completed" | "stopped" | "failed",
    answer?: { issue?: IssueProposal; text?: string; sources?: Source[]; neurons: number },
  ) {
    await this.db
      .update(jobs)
      .set({
        status,
        updated: Date.now(),
        answer: answer?.text,
        issue: answer?.issue,
        sources: answer?.sources,
        neurons: answer?.neurons,
      })
      .where(and(eq(jobs.session, session), eq(jobs.id, id), eq(jobs.status, "running")));
  }
  async messages(session: string): Promise<Message[]> {
    const rows = await this.db
      .select()
      .from(jobs)
      .where(eq(jobs.session, session))
      .orderBy(asc(jobs.seq));
    return rows.flatMap<Message>((j) => {
      const messages: Message[] = [{ id: j.id, role: "user", text: j.question, sources: [] }];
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
