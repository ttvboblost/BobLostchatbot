import { integer, jsonb, pgTable, text, timestamp, index, uuid } from "drizzle-orm/pg-core";

export const replyOutboxTable = pgTable("reply_outbox", {
  id: text("id").primaryKey(),
  commandLogId: uuid("command_log_id"),
  acceptedStatus: text("accepted_status").notNull().default("executed"),
  failureStatus: text("failure_status").notNull().default("send_failed"),
  action: text("action").notNull().default("command"),
  diagnosticContext: jsonb("diagnostic_context").$type<Record<string, unknown>>(),
  groupId: text("group_id").notNull(),
  text: text("text").notNull(),
  mentions: jsonb("mentions").$type<string[]>().notNull().default([]),
  attempts: integer("attempts").notNull().default(0),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("reply_outbox_pending_idx").on(table.status, table.nextAttemptAt)]).enableRLS();
