import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "./schema";

/** Driver-neutral Drizzle handle: Neon (production) and PGlite (local dev and tests) both satisfy it. */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

/** The transaction handle passed to `db.transaction(async (tx) => ...)`. */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Anything that can run queries: the database itself or an open transaction. */
export type Executor = Database | Tx;
