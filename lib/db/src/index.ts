import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import { validateSupabaseSessionUrl } from "./supabase-url";

const { Pool } = pg;

let databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL must be set for database access.");
}
const expectedProject = process.env.BOBLOST_EXPECT_SUPABASE_REF;
if (expectedProject) databaseUrl = validateSupabaseSessionUrl(databaseUrl, expectedProject);

// A dedicated schema allows a chatbot database to grow without touching other apps.
export const databaseSchema = process.env.BOBLOST_DB_SCHEMA ?? "public";
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(databaseSchema)) {
  throw new Error("Invalid BOBLOST_DB_SCHEMA");
}
export const pool = new Pool({
  connectionString: databaseUrl,
  ...(expectedProject ? { ssl: { rejectUnauthorized: true, ...(process.env.DATABASE_SSL_CA ? { ca: process.env.DATABASE_SSL_CA } : {}) } } : {}),
  max: 5,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  application_name: "boblost-whatsapp-bot",
  ...(databaseSchema !== "public" ? {
    // pg-pool awaits this hook before leasing a new connection. Use session pooling.
    onConnect: async (client: pg.ClientBase) => {
      await client.query('SET search_path TO "' + databaseSchema + '"');
    },
  } : {}),
});
export const db = drizzle(pool, { schema });

export * from "./schema";
