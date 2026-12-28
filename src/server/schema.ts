import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { IssueProposal, Source } from "../protocol";

export const sessions = sqliteTable(
  "sessions",
  {
    id: text().primaryKey(),
    owner: text().notNull(),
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
