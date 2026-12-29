import { jsonb, pgTable, text, timestamp, uuid, index, uniqueIndex } from "drizzle-orm/pg-core";
import { authorizedGroupsTable } from "./groups.js";
import { commandsTable } from "./commands.js";

export const streamRegistrationsTable=pgTable("stream_registrations",{
  id:uuid("id").defaultRandom().primaryKey(),
  groupId:text("group_id").notNull().references(()=>authorizedGroupsTable.groupId,{onDelete:"cascade"}),
  commandId:uuid("command_id").notNull().references(()=>commandsTable.id,{onDelete:"cascade"}),
  senderKey:text("sender_key").notNull(),
  aliases:text("aliases").array().notNull(),
  links:jsonb("links").notNull().$type<{platform:string;url:string;handle:string}[]>(),
  generatedText:text("generated_text").notNull(),
  updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[uniqueIndex("stream_registrations_group_sender_uidx").on(t.groupId,t.senderKey),uniqueIndex("stream_registrations_command_uidx").on(t.commandId),index("stream_registrations_group_idx").on(t.groupId)]).enableRLS();
