import * as schema from "./schema";
import type { Database } from "./types";

export type { Database, Executor, Tx } from "./types";

const globalForDb = globalThis as unknown as { __aihqDb?: Promise<Database> };

/**
 * Process-wide database handle.
 * - `DATABASE_URL` set: Neon serverless Postgres over a WebSocket pool (transactions need it).
 * - Not set outside production: embedded PGlite, in memory or at `PGLITE_DIR`.
 * - Not set in production: fail loudly rather than silently losing data.
 */
export function getDb(): Promise<Database> {
  globalForDb.__aihqDb ??= connect();
  return globalForDb.__aihqDb;
}

async function connect(): Promise<Database> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("@neondatabase/serverless");
    const { drizzle } = await import("drizzle-orm/neon-serverless");
    return drizzle(new Pool({ connectionString: url }), { schema }) as unknown as Database;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL environment variable is not set");
  }
  const { createPgliteDb } = await import("./pglite");
  return createPgliteDb(process.env.PGLITE_DIR || undefined);
}
