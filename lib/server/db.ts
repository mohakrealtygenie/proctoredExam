import "server-only";

import pg from "pg";

import { databaseSsl, databaseUrl } from "./config";
import { resilientSocket } from "./dns-fallback";

/**
 * Postgres access. The exam app only ever writes to the `proctor` schema; the
 * one LMS table it touches, public.users, is read-only from here (see
 * lms-users.ts and auth.ts).
 *
 * The pool is small on purpose: the database is shared with the LMS.
 */

// Return BIGINT/COUNT(*) as numbers (all our values fit comfortably).
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));
// NUMERIC (scores, percentages) as numbers.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => Number(v));

const globalForDb = globalThis as unknown as { __proctorPool?: pg.Pool };

export function pool(): pg.Pool {
  if (!globalForDb.__proctorPool) {
    const p = new pg.Pool({
      connectionString: databaseUrl(),
      ssl: databaseSsl(),
      // Survive a local DNS resolver that fails for a few seconds (see dns-fallback.ts).
      stream: resilientSocket,
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      // Supabase's pooler, NAT gateways and a sleeping laptop all drop idle connections
      // silently. Close idle ones early, recycle old ones, and let TCP keep-alive notice dead
      // sockets, so a request is rarely handed a connection that is already gone.
      idleTimeoutMillis: 10_000,
      maxLifetimeSeconds: 300,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      application_name: "exam-proctoring",
      // A runaway query must never hold LMS resources for long.
      statement_timeout: 15_000,
    });
    // An idle connection closed by the server (pooler timeout, restart). The pool drops it and
    // opens a new one on demand, so this is routine: log one line, not the whole client object.
    p.on("error", (error) => {
      const code = (error as { code?: string }).code;
      console.warn(`[proctor] idle database connection closed${code ? ` (${code})` : ""}: ${error.message}`);
    });
    globalForDb.__proctorPool = p;
  }
  return globalForDb.__proctorPool;
}

export type Queryable = pg.Pool | pg.PoolClient;

/**
 * Nothing reached the server: the connection was already dead, or a new one could not be
 * opened (DNS lookup failed, refused, timed out while connecting). Always safe to retry.
 */
function neverSent(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "EPIPE" || code === "ERR_STREAM_DESTROYED") return true;
  // DNS: the local resolver (often a home router) failed to answer for a moment.
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ECONNREFUSED" || code === "EHOSTUNREACH" || code === "ENETUNREACH") return true;
  return /Client was closed|Connection terminated unexpectedly|connection timeout|timeout expired/i.test(String((error as Error)?.message));
}

/**
 * Waits before retry `attempt` (1-based). About 10 s in all: long enough to ride out a Wi-Fi
 * or router hiccup (DNS and routing gone for a few seconds), short enough that a real outage
 * still surfaces as an error.
 */
const BACKOFF_MS = [250, 750, 1_500, 2_500, 5_000];
function backoff(attempt: number): Promise<void> {
  return new Promise((r) => setTimeout(r, BACKOFF_MS[attempt - 1] ?? 5_000));
}

const MAX_ATTEMPTS = BACKOFF_MS.length + 1;

/** The connection broke (before or during the query). */
function connectionLost(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return neverSent(error) || code === "ECONNRESET" || code === "ETIMEDOUT" || code === "57P01" || code === "57P02" || code === "57P03";
}

const READ_ONLY = /^\s*(select|with\s+(?![\s\S]*\b(insert|update|delete)\b))/i;

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
  client: Queryable = pool(),
): Promise<T[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await client.query<T>(sql, params);
      return result.rows;
    } catch (error) {
      // A stale pooled connection or a failed connect: retry on a fresh connection. The pool has
      // already discarded the broken client. Writes are retried only when they certainly never
      // reached the server.
      const retry = client instanceof pg.Pool && connectionLost(error) && (neverSent(error) || READ_ONLY.test(sql));
      if (!retry || attempt >= MAX_ATTEMPTS) throw error;
      console.warn(`[proctor] database unreachable (${(error as { code?: string }).code ?? "connection lost"}); retry ${attempt}`);
      await backoff(attempt);
    }
  }
}

export async function queryOne<T extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
  client: Queryable = pool(),
): Promise<T | null> {
  const rows = await query<T>(sql, params, client);
  return rows[0] ?? null;
}

/** A pooled client that has just run BEGIN. A dead connection is replaced (BEGIN changes nothing). */
async function begin(): Promise<pg.PoolClient> {
  for (let attempt = 1; ; attempt++) {
    let client: pg.PoolClient | undefined;
    try {
      client = await pool().connect();
      await client.query("BEGIN");
      return client;
    } catch (error) {
      // Destroy rather than return a broken connection to the pool.
      client?.release(error instanceof Error ? error : true);
      if (attempt >= MAX_ATTEMPTS || !connectionLost(error)) throw error;
      console.warn(`[proctor] database unreachable before a transaction (${(error as { code?: string }).code ?? "connection lost"}); retry ${attempt}`);
      await backoff(attempt);
    }
  }
}

/** Runs `fn` in a transaction on one connection; rolls back on any error. */
export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await begin();
  let broken: Error | undefined;
  try {
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (connectionLost(error)) broken = error instanceof Error ? error : new Error(String(error));
    else await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release(broken);
  }
}

/** Epoch milliseconds from a timestamptz column (pg returns Date). */
export function ms(value: Date | string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  const t = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

export function msOrThrow(value: Date | string | number): number {
  const t = ms(value);
  if (t === null) throw new Error("Invalid timestamp from database.");
  return t;
}
