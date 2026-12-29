import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is not configured in the environment.");
}

const globalForDb = globalThis as unknown as {
  posPgPool?: Pool;
};

export const pool =
  globalForDb.posPgPool ??
  new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.posPgPool = pool;
}

export const db = drizzle(pool, { schema });
export type PosDb = typeof db;
