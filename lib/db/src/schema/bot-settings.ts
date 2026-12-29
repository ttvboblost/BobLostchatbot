import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const botSettingsTable = pgTable("bot_settings", {
  id: text("id").primaryKey().default("primary"),
  seedVersion: integer("seed_version").notNull().default(0),
  desiredConnection: boolean("desired_connection").notNull().default(true),
  timezone: text("timezone").notNull().default("America/Sao_Paulo"),
  panelConfig: jsonb("panel_config"),
  liveIntegrationConfig: jsonb("live_integration_config"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}).enableRLS();
