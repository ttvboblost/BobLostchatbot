import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
export const adminSessionsTable = pgTable("admin_sessions", {
  idHash: text("id_hash").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}).enableRLS();
