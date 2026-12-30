import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { authorizedGroupsTable } from "./groups.js";

export const groupAutomationsTable = pgTable("group_automations", {
  groupId: text("group_id").primaryKey().references(() => authorizedGroupsTable.groupId, { onDelete: "cascade" }),
  config: jsonb("config").notNull().$type<unknown>(),
  lastReplyAt: timestamp("last_reply_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();
