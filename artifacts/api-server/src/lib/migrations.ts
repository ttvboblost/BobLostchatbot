import { pool, databaseSchema } from "@workspace/db";

// Baseline generated from the Drizzle schema and made additive for existing installs.
// Apply in a single transaction; never drop data or reset the WhatsApp session.
const migrations = [{ version: 1, sql: `
CREATE TABLE IF NOT EXISTS "bot_settings" (
	"id" text PRIMARY KEY DEFAULT 'primary' NOT NULL,
	"desired_connection" boolean DEFAULT true NOT NULL,
	"timezone" text DEFAULT 'America/Sao_Paulo' NOT NULL,
	"live_integration_config" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE "bot_settings" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "afk_statuses" (
	"group_id" text NOT NULL,
	"user_jid" text NOT NULL,
	"reason" text NOT NULL,
	"activated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "afk_statuses_group_user_pk" PRIMARY KEY("group_id","user_jid")
);


ALTER TABLE "afk_statuses" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "processed_message_events" (
	"group_id" text NOT NULL,
	"message_id" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_message_events_group_message_pk" PRIMARY KEY("group_id","message_id")
);


ALTER TABLE "processed_message_events" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "admin_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE "admin_audit_logs" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "command_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"command_id" uuid,
	"command_name" text NOT NULL,
	"group_id" text NOT NULL,
	"sender_jid" text,
	"status" text NOT NULL,
	"error_name" text,
	"error_message" text,
	"error_code" text,
	"error_status_code" integer,
	"error_context" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE "command_logs" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"response_content" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commands_name_unique" UNIQUE("name")
);


ALTER TABLE "commands" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "authorized_groups" (
	"group_id" text PRIMARY KEY NOT NULL,
	"group_name" text,
	"is_authorized" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE "authorized_groups" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "whatsapp_auth_keys" (
	"session_id" text NOT NULL,
	"key_type" text NOT NULL,
	"key_id" text NOT NULL,
	"encrypted_value" text NOT NULL,
	CONSTRAINT "whatsapp_auth_keys_pk" PRIMARY KEY("session_id","key_type","key_id")
);


ALTER TABLE "whatsapp_auth_keys" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "whatsapp_sessions" (
	"id" text PRIMARY KEY DEFAULT 'primary' NOT NULL,
	"encrypted_creds" text,
	"connected" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE "whatsapp_sessions" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "reply_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"group_id" text NOT NULL,
	"text" text NOT NULL,
	"mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE "reply_outbox" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "admin_sessions" (
	"id_hash" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);


ALTER TABLE "admin_sessions" ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN ALTER TABLE "command_logs" ADD CONSTRAINT "command_logs_command_id_commands_id_fk" FOREIGN KEY ("command_id") REFERENCES "commands"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "whatsapp_auth_keys" ADD CONSTRAINT "whatsapp_auth_keys_session_fk" FOREIGN KEY ("session_id") REFERENCES "whatsapp_sessions"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "afk_statuses_user_idx" ON "afk_statuses" USING btree ("user_jid");

CREATE INDEX IF NOT EXISTS "processed_message_events_processed_at_idx" ON "processed_message_events" USING btree ("processed_at");

CREATE INDEX IF NOT EXISTS "admin_audit_logs_created_idx" ON "admin_audit_logs" USING btree ("created_at");

CREATE INDEX IF NOT EXISTS "admin_audit_logs_resource_idx" ON "admin_audit_logs" USING btree ("resource_type","resource_id");

CREATE INDEX IF NOT EXISTS "command_logs_created_at_idx" ON "command_logs" USING btree ("created_at");

CREATE INDEX IF NOT EXISTS "command_logs_group_created_idx" ON "command_logs" USING btree ("group_id","created_at");

CREATE INDEX IF NOT EXISTS "command_logs_name_created_idx" ON "command_logs" USING btree ("command_name","created_at");

CREATE INDEX IF NOT EXISTS "commands_active_name_idx" ON "commands" USING btree ("is_active","name");

CREATE INDEX IF NOT EXISTS "authorized_groups_active_idx" ON "authorized_groups" USING btree ("is_authorized");

CREATE INDEX IF NOT EXISTS "authorized_groups_name_idx" ON "authorized_groups" USING btree ("group_name");

CREATE INDEX IF NOT EXISTS "whatsapp_auth_keys_type_idx" ON "whatsapp_auth_keys" USING btree ("session_id","key_type");

CREATE INDEX IF NOT EXISTS "reply_outbox_pending_idx" ON "reply_outbox" USING btree ("status","next_attempt_at");
ALTER TABLE "bot_settings" ADD COLUMN IF NOT EXISTS "desired_connection" boolean DEFAULT true NOT NULL;
ALTER TABLE "bot_settings" ADD COLUMN IF NOT EXISTS "live_integration_config" jsonb;
ALTER TABLE "bot_settings" ADD COLUMN IF NOT EXISTS "seed_version" integer DEFAULT 0 NOT NULL;
ALTER TABLE "command_logs" ADD COLUMN IF NOT EXISTS "error_name" text;
ALTER TABLE "command_logs" ADD COLUMN IF NOT EXISTS "error_message" text;
ALTER TABLE "command_logs" ADD COLUMN IF NOT EXISTS "error_code" text;
ALTER TABLE "command_logs" ADD COLUMN IF NOT EXISTS "error_status_code" integer;
ALTER TABLE "command_logs" ADD COLUMN IF NOT EXISTS "error_context" jsonb;
` }, { version: 2, sql: `ALTER TABLE afk_statuses ADD COLUMN IF NOT EXISTS aliases text[] NOT NULL DEFAULT '{}'::text[];` }, { version: 3, sql: `
ALTER TABLE reply_outbox ADD COLUMN IF NOT EXISTS command_log_id uuid;
ALTER TABLE reply_outbox ADD COLUMN IF NOT EXISTS accepted_status text NOT NULL DEFAULT 'executed';
ALTER TABLE reply_outbox ADD COLUMN IF NOT EXISTS failure_status text NOT NULL DEFAULT 'send_failed';
ALTER TABLE reply_outbox ADD COLUMN IF NOT EXISTS action text NOT NULL DEFAULT 'command';
ALTER TABLE reply_outbox ADD COLUMN IF NOT EXISTS diagnostic_context jsonb;
` }, { version: 4, sql: `
CREATE TABLE IF NOT EXISTS owner_device_access (
  id integer PRIMARY KEY CHECK (id = 1),
  activation_code_hash text NOT NULL,
  token_hash text,
  activated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE owner_device_access ENABLE ROW LEVEL SECURITY;
` }, { version: 5, sql: `
CREATE TABLE IF NOT EXISTS group_automations (
  group_id text PRIMARY KEY REFERENCES authorized_groups(group_id) ON DELETE CASCADE,
  config jsonb NOT NULL,
  last_reply_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE group_automations ENABLE ROW LEVEL SECURITY;
` }, { version: 6, sql: `ALTER TABLE bot_settings ADD COLUMN IF NOT EXISTS panel_config jsonb;` }, { version: 7, sql: `
CREATE TABLE IF NOT EXISTS stream_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id text NOT NULL REFERENCES authorized_groups(group_id) ON DELETE CASCADE,
  command_id uuid NOT NULL REFERENCES commands(id) ON DELETE CASCADE,
  sender_key text NOT NULL,
  aliases text[] NOT NULL,
  links jsonb NOT NULL,
  generated_text text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS stream_registrations_group_sender_uidx ON stream_registrations(group_id,sender_key);
CREATE UNIQUE INDEX IF NOT EXISTS stream_registrations_command_uidx ON stream_registrations(command_id);
CREATE INDEX IF NOT EXISTS stream_registrations_group_idx ON stream_registrations(group_id);
ALTER TABLE stream_registrations ENABLE ROW LEVEL SECURITY;
` }];
export async function migrateDatabase(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(791526431)");
    if (databaseSchema !== "public") {
      await client.query('CREATE SCHEMA IF NOT EXISTS "' + databaseSchema + '"');
      const result = await client.query("SELECT current_schema() AS name");
      if (result.rows[0]?.name !== databaseSchema) throw new Error("Private chatbot schema was not selected");
    }
    await client.query("CREATE TABLE IF NOT EXISTS boblost_schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    await client.query("ALTER TABLE boblost_schema_migrations ENABLE ROW LEVEL SECURITY");
    for (const migration of migrations) {
      const result = await client.query("SELECT 1 FROM boblost_schema_migrations WHERE version = $1", [migration.version]);
      if (result.rowCount) continue;
      await client.query(migration.sql);
      await client.query("INSERT INTO boblost_schema_migrations(version) VALUES ($1)", [migration.version]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
