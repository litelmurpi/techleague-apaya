import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "./schema";
import type { Database } from "./types";

const MIGRATIONS_FOLDER = path.join(/* turbopackIgnore: true */ process.cwd(), "drizzle");

/**
 * Embedded Postgres for local development and tests, with the committed migrations applied.
 * `dataDir` omitted means in memory. PGlite runs a single connection, so transactions are
 * serialized; row-lock concurrency is only exercised for real against Neon.
 */
export async function createPgliteDb(dataDir?: string): Promise<Database> {
  const client = new PGlite(dataDir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return db as unknown as Database;
}
