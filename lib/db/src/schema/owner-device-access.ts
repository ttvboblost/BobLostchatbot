import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
export const ownerDeviceAccessTable = pgTable("owner_device_access", {
  id: integer("id").primaryKey(),
  activationCodeHash: text("activation_code_hash").notNull(),
  tokenHash: text("token_hash"),
  activatedAt: timestamp("activated_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();
