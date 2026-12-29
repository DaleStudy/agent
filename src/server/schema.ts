import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { Attachment, IssueProposal, Metrics, Source } from "../protocol";

export const sessions = sqliteTable(
  "sessions",
  {
    id: text().primaryKey(),
    owner: text().notNull(),
    discordScope: text(),
    title: text(),
    login: text(),
    archived: integer({ mode: "boolean" }).notNull().default(false),
    deleted: integer(),
    created: integer().notNull(),
  },
  (t) => [index("sessions_owner").on(t.owner)],
);

export const jobs = sqliteTable(
  "jobs",
  {
    seq: integer().primaryKey({ autoIncrement: true }),
    session: text()
      .notNull()
      .references(() => sessions.id),
    id: text().notNull(),
    question: text().notNull(),
    answer: text(),
    files: text({ mode: "json" }).$type<Attachment[]>(),
    metrics: text({ mode: "json" }).$type<Metrics>(),
    issue: text({ mode: "json" }).$type<IssueProposal>(),
    sources: text({ mode: "json" }).$type<Source[]>(),
    status: text({ enum: ["running", "completed", "stopped", "failed"] }).notNull(),
    started: integer().notNull(),
    updated: integer().notNull(),
    neurons: integer().notNull(),
  },
  (t) => [
    uniqueIndex("session_request").on(t.session, t.id),
    index("history").on(t.session, t.seq),
    index("daily").on(t.started),
    index("active").on(t.status, t.started),
  ],
);

export const audit = sqliteTable("audit", {
  seq: integer().primaryKey({ autoIncrement: true }),
  actor: text().notNull(),
  target: text()
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  at: integer().notNull(),
  reason: text().notNull(),
  action: text().notNull(),
});
export const totals = sqliteTable(
  "totals",
  {
    month: text().notNull(),
    kind: text().notNull(),
    repo: text().notNull(),
    status: text().notNull(),
    count: integer().notNull(),
    neurons: integer().notNull(),
    elapsed: integer().notNull(),
    sandbox: integer().notNull(),
    ai: integer().notNull(),
    aiErrors: integer().notNull(),
    github: integer().notNull(),
    githubErrors: integer().notNull(),
    commands: integer().notNull(),
    commandErrors: integer().notNull(),
  },
  (t) => [uniqueIndex("monthly").on(t.month, t.kind, t.repo, t.status)],
);

export const discordLinks = sqliteTable("discord_links", {
  owner: text().primaryKey(),
  member: text().notNull().unique(),
  version: text().notNull(),
});
export const discordEvents = sqliteTable("discord_events", {
  seq: integer().primaryKey({ autoIncrement: true }),
  owner: text().notNull(),
  member: text().notNull(),
  action: text().notNull(),
  at: integer().notNull(),
});
export const discordStates = sqliteTable("discord_states", {
  owner: text().primaryKey(),
  state: text().notNull(),
  binding: text().notNull(),
  verifier: text().notNull(),
  expires: integer().notNull(),
});
export const discordSources = sqliteTable(
  "discord_sources",
  {
    session: text()
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    channel: text().notNull(),
  },
  (t) => [uniqueIndex("discord_source").on(t.session, t.channel)],
);
