import {
  getD1QuotaStatus,
  isD1QuotaBlocked,
  isD1QuotaError,
  markD1QuotaBlocked,
  workerCache,
} from './cache';
import { loadFastMetaSummary, todayDayKey } from './db';
import { loadMetaFromSnapshot } from './snapshotFallback';

export const CLOUDFLARE_FREE_LIMITS = {
  d1_reads_daily: 5_000_000,
  d1_writes_daily: 100_000,
  worker_requests_daily: 100_000,
} as const;

const FLUSH_REQUEST_THRESHOLD = 25;
const FLUSH_INTERVAL_MS = 120_000;
const RECENT_MAX = 60;

export type TelemetrySource = 'd1' | 'cache' | 'snapshot' | 'none';
export type TelemetryRange = '24h' | '7d' | '30d';

export interface RequestMetrics {
  d1Queries: number;
  rowsRead: number;
  rowsWritten: number;
  sqlMs: number;
  dbSizeBytes: number;
  d1Colo: string;
}

export interface RecentRequestEntry {
  id: string;
  ts: number;
  method: string;
  route: string;
  status: number;
  source: TelemetrySource;
  d1_queries: number;
  rows_read: number;
  rows_written: number;
  ms: number;
  city: string;
  country: string;
  colo: string;
}

interface HourlyDelta {
  day_utc: string;
  hour_utc: number;
  requests: number;
  d1_queries: number;
  rows_read: number;
  rows_written: number;
  cache_hits: number;
  snapshot_hits: number;
  d1_hits: number;
  errors_4xx: number;
  errors_5xx: number;
  quota_blocks: number;
  total_ms: number;
  max_ms: number;
}

interface RouteDelta {
  day_utc: string;
  route: string;
  requests: number;
  d1_queries: number;
  rows_read: number;
  rows_written: number;
  cache_hits: number;
  snapshot_hits: number;
  errors: number;
  total_ms: number;
  max_ms: number;
}

export interface TelemetrySummaryTotals {
  requests: number;
  d1_queries: number;
  rows_read: number;
  rows_written: number;
  cache_hits: number;
  snapshot_hits: number;
  d1_hits: number;
  errors_4xx: number;
  errors_5xx: number;
  quota_blocks: number;
  avg_ms: number;
  max_ms: number;
  cache_hit_pct: number;
  reads_per_req: number;
}

const KNOWN_ROUTES = new Set([
  '/api/health',
  '/api/meta',
  '/api/cities',
  '/api/components',
  '/api/heatmap',
  '/api/catalog',
  '/api/search',
  '/api/map',
  '/api/compare',
  '/api/price-history',
  '/api/deals',
  '/api/alerts',
  '/api/garage',
  '/api/builds',
  '/api/builder-facets',
  '/api/configurator/candidates',
  '/api/configurator/evaluate',
  '/api/session',
  '/api/session/revoke',
  '/api/sync-live-status',
  '/api/yandex-status',
  '/api/recommend',
  '/api/evaluate',
  '/api/swap-candidates',
  '/api/delivery',
  '/api/audit-link',
  '/api/bundle-check',
  '/api/cart-optimize',
  '/api/sync-live',
  '/api/sync-yml',
  '/api/telegram/webhook',
  '/api/admin/actions',
  '/cron/live-sync',
]);

// Module-level isolate telemetry accumulators
const isolateStartedAt = Math.floor(Date.now() / 1000);
let isolateRequests = 0;
let isolateD1Queries = 0;
let isolateRowsRead = 0;
let isolateRowsWritten = 0;
let latestDbSizeBytes = 0;
let latestD1Colo = '';
let pendingRequestsCount = 0;
let lastFlushAt = 0;
let flushInProgress = false;
let reqSeq = 0;
let ownerSeededHash = '';

let pendingHourly = new Map<string, HourlyDelta>();
let pendingRoutes = new Map<string, RouteDelta>();
const recentRequests: RecentRequestEntry[] = [];

const RAW_STMT = Symbol('rawStmt');

export function createRequestMetrics(): RequestMetrics {
  return {
    d1Queries: 0,
    rowsRead: 0,
    rowsWritten: 0,
    sqlMs: 0,
    dbSizeBytes: 0,
    d1Colo: '',
  };
}

function harvestMeta(metrics: RequestMetrics, meta?: D1Meta | null): void {
  if (!meta) return;
  metrics.rowsRead += Number(meta.rows_read || 0);
  metrics.rowsWritten += Number(meta.rows_written || 0);
  metrics.sqlMs += Number(meta.duration || 0);
  const sizeAfter = Number(meta.size_after || 0);
  if (sizeAfter > 0) metrics.dbSizeBytes = sizeAfter;
  if (meta.served_by_colo) metrics.d1Colo = String(meta.served_by_colo);
}

/**
 * Wraps D1Database to harvest exact rows_read, rows_written, query count, and latency.
 * Unwraps statements inside batch() to avoid Cloudflare workerd Illegal invocation errors.
 */
export function instrumentD1(rawDb: D1Database, metrics: RequestMetrics): D1Database {
  const wrapStmt = (rawStmt: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = {
      [RAW_STMT]: rawStmt,
      bind(...values: unknown[]): D1PreparedStatement {
        return wrapStmt(rawStmt.bind(...values));
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        metrics.d1Queries += 1;
        if (typeof rawStmt.all === 'function') {
          const res = await rawStmt.all<Record<string, unknown>>();
          if (res && typeof res === 'object' && 'results' in res) {
            harvestMeta(metrics, res.meta);
            const firstRow = res.results?.[0];
            if (!firstRow) return null;
            if (colName !== undefined) {
              return (firstRow[colName] as T) ?? null;
            }
            return firstRow as unknown as T;
          }
        }
        return colName !== undefined
          ? rawStmt.first<T>(colName)
          : rawStmt.first<T>();
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        metrics.d1Queries += 1;
        const res = await rawStmt.run<T>();
        harvestMeta(metrics, res?.meta);
        return res;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        metrics.d1Queries += 1;
        const res = await rawStmt.all<T>();
        harvestMeta(metrics, res?.meta);
        return res;
      },
      async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<unknown> {
        metrics.d1Queries += 1;
        return options
          ? rawStmt.raw<T>(options as { columnNames: true })
          : rawStmt.raw<T>();
      },
    };
    return wrapped as unknown as D1PreparedStatement;
  };

  const wrappedDb = {
    prepare(query: string): D1PreparedStatement {
      return wrapStmt(rawDb.prepare(query));
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const rawStmts = statements.map(
        (s) => (s as unknown as Record<symbol, D1PreparedStatement>)[RAW_STMT] ?? s
      );
      metrics.d1Queries += rawStmts.length;
      const results = await rawDb.batch<T>(rawStmts);
      if (Array.isArray(results)) {
        for (const r of results) harvestMeta(metrics, r?.meta);
      }
      return results;
    },
    async exec(query: string): Promise<D1ExecResult> {
      const res = await rawDb.exec(query);
      metrics.d1Queries += Math.max(1, Number(res?.count || 1));
      metrics.sqlMs += Number(res?.duration || 0);
      return res;
    },
    withSession(constraintOrBookmark?: D1SessionBookmark | D1SessionConstraint): D1DatabaseSession {
      return rawDb.withSession(constraintOrBookmark);
    },
    dump(): Promise<ArrayBuffer> {
      return rawDb.dump();
    },
  };

  return wrappedDb as unknown as D1Database;
}

export function normalizeApiRoute(pathname: string): string {
  if (pathname.startsWith('/api/item/')) return '/api/item/:id';
  if (pathname.startsWith('/api/builds/')) return '/api/builds/:id';
  if (pathname.startsWith('/api/alerts/')) return '/api/alerts/:id';
  if (pathname.startsWith('/api/garage/')) return '/api/garage/:id';
  if (KNOWN_ROUTES.has(pathname)) return pathname;
  return '/api/other';
}

/**
 * Seeds or updates the owner device row without running any runtime/cron DDL.
 * Tables and indexes must already exist via migrations/0005_admin_telemetry.sql.
 */
export async function ensureOwnerSeeded(
  rawDb: D1Database,
  ownerTokenHash = '',
  ownerLabel = 'Основной ПК владельца'
): Promise<void> {
  if (isD1QuotaBlocked()) return;
  const cleanHash = ownerTokenHash.trim().toLowerCase();
  if (!cleanHash || ownerSeededHash === cleanHash) return;

  const nowSec = Math.floor(Date.now() / 1000);
  try {
    await rawDb
      .prepare(
        `INSERT INTO admin_devices (id, label, token_hash, role, is_owner, created_at, last_seen_at, revoked_at)
         VALUES ('owner_primary', ?, ?, 'owner', 1, ?, 0, 0)
         ON CONFLICT(id) DO UPDATE SET
           label = excluded.label,
           token_hash = excluded.token_hash,
           role = 'owner',
           is_owner = 1,
           revoked_at = 0
         WHERE admin_devices.label != excluded.label
            OR admin_devices.token_hash != excluded.token_hash
            OR admin_devices.role != 'owner'
            OR admin_devices.is_owner != 1
            OR admin_devices.revoked_at != 0`
      )
      .bind(ownerLabel, cleanHash, nowSec)
      .run();
    ownerSeededHash = cleanHash;
  } catch (err) {
    if (isD1QuotaError(err)) {
      markD1QuotaBlocked(err);
      return;
    }
    const msg = err instanceof Error ? err.message : String(err || '');
    if (msg.toLowerCase().includes('no such table')) {
      throw new Error('Отсутствует таблица admin_devices: примените миграцию migrations/0005_admin_telemetry.sql.');
    }
    throw err;
  }
}

export function recordApiTelemetry(entry: {
  method: string;
  route: string;
  status: number;
  source: TelemetrySource;
  durationMs: number;
  metrics: RequestMetrics;
  city: string;
  country: string;
  colo: string;
  quotaBlocked?: boolean;
}): void {
  const now = new Date();
  const dayUtc = now.toISOString().slice(0, 10);
  const hourUtc = now.getUTCHours();
  const ms = Math.max(0, Math.round(entry.durationMs));
  const isCache = entry.source === 'cache';
  const isSnap = entry.source === 'snapshot';
  const isD1 = entry.source === 'd1' || (!isCache && !isSnap && entry.metrics.d1Queries > 0);
  const is4xx = entry.status >= 400 && entry.status < 500 ? 1 : 0;
  const is5xx = entry.status >= 500 ? 1 : 0;
  const isErr = is4xx || is5xx ? 1 : 0;

  isolateRequests += 1;
  isolateD1Queries += entry.metrics.d1Queries;
  isolateRowsRead += entry.metrics.rowsRead;
  isolateRowsWritten += entry.metrics.rowsWritten;
  if (entry.metrics.dbSizeBytes > 0) latestDbSizeBytes = entry.metrics.dbSizeBytes;
  if (entry.metrics.d1Colo) latestD1Colo = entry.metrics.d1Colo;
  pendingRequestsCount += 1;

  const hKey = `${dayUtc}|${hourUtc}`;
  const h = pendingHourly.get(hKey) ?? {
    day_utc: dayUtc,
    hour_utc: hourUtc,
    requests: 0,
    d1_queries: 0,
    rows_read: 0,
    rows_written: 0,
    cache_hits: 0,
    snapshot_hits: 0,
    d1_hits: 0,
    errors_4xx: 0,
    errors_5xx: 0,
    quota_blocks: 0,
    total_ms: 0,
    max_ms: 0,
  };
  h.requests += 1;
  h.d1_queries += entry.metrics.d1Queries;
  h.rows_read += entry.metrics.rowsRead;
  h.rows_written += entry.metrics.rowsWritten;
  h.cache_hits += isCache ? 1 : 0;
  h.snapshot_hits += isSnap ? 1 : 0;
  h.d1_hits += isD1 ? 1 : 0;
  h.errors_4xx += is4xx;
  h.errors_5xx += is5xx;
  h.quota_blocks += entry.quotaBlocked ? 1 : 0;
  h.total_ms += ms;
  h.max_ms = Math.max(h.max_ms, ms);
  pendingHourly.set(hKey, h);

  const rKey = `${dayUtc}|${entry.route}`;
  const r = pendingRoutes.get(rKey) ?? {
    day_utc: dayUtc,
    route: entry.route,
    requests: 0,
    d1_queries: 0,
    rows_read: 0,
    rows_written: 0,
    cache_hits: 0,
    snapshot_hits: 0,
    errors: 0,
    total_ms: 0,
    max_ms: 0,
  };
  r.requests += 1;
  r.d1_queries += entry.metrics.d1Queries;
  r.rows_read += entry.metrics.rowsRead;
  r.rows_written += entry.metrics.rowsWritten;
  r.cache_hits += isCache ? 1 : 0;
  r.snapshot_hits += isSnap ? 1 : 0;
  r.errors += isErr;
  r.total_ms += ms;
  r.max_ms = Math.max(r.max_ms, ms);
  pendingRoutes.set(rKey, r);

  reqSeq += 1;
  recentRequests.unshift({
    id: `${Math.floor(now.getTime())}_${reqSeq}`,
    ts: Math.floor(now.getTime() / 1000),
    method: entry.method,
    route: entry.route,
    status: entry.status,
    source: entry.source,
    d1_queries: entry.metrics.d1Queries,
    rows_read: entry.metrics.rowsRead,
    rows_written: entry.metrics.rowsWritten,
    ms,
    city: entry.city,
    country: entry.country,
    colo: entry.colo || entry.metrics.d1Colo || '',
  });
  if (recentRequests.length > RECENT_MAX) recentRequests.length = RECENT_MAX;
}

export async function maybeFlushTelemetry(
  rawDb: D1Database,
  force = false
): Promise<{ flushed: boolean; rows: number }> {
  if (isD1QuotaBlocked() || flushInProgress) return { flushed: false, rows: 0 };
  if (!pendingHourly.size && !pendingRoutes.size) return { flushed: false, rows: 0 };

  const elapsed = Date.now() - lastFlushAt;
  if (!force && pendingRequestsCount < FLUSH_REQUEST_THRESHOLD && elapsed < FLUSH_INTERVAL_MS) {
    return { flushed: false, rows: 0 };
  }

  flushInProgress = true;
  const hourlySnap = pendingHourly;
  const routeSnap = pendingRoutes;
  const countSnap = pendingRequestsCount;
  pendingHourly = new Map();
  pendingRoutes = new Map();
  pendingRequestsCount = 0;

  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const stmts: D1PreparedStatement[] = [];

    for (const h of hourlySnap.values()) {
      stmts.push(
        rawDb
          .prepare(
            `INSERT INTO server_telemetry_hourly
               (day_utc, hour_utc, requests, d1_queries, rows_read, rows_written, cache_hits, snapshot_hits, d1_hits, errors_4xx, errors_5xx, quota_blocks, total_ms, max_ms, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(day_utc, hour_utc) DO UPDATE SET
               requests = requests + excluded.requests,
               d1_queries = d1_queries + excluded.d1_queries,
               rows_read = rows_read + excluded.rows_read,
               rows_written = rows_written + excluded.rows_written,
               cache_hits = cache_hits + excluded.cache_hits,
               snapshot_hits = snapshot_hits + excluded.snapshot_hits,
               d1_hits = d1_hits + excluded.d1_hits,
               errors_4xx = errors_4xx + excluded.errors_4xx,
               errors_5xx = errors_5xx + excluded.errors_5xx,
               quota_blocks = quota_blocks + excluded.quota_blocks,
               total_ms = total_ms + excluded.total_ms,
               max_ms = MAX(max_ms, excluded.max_ms),
               updated_at = excluded.updated_at`
          )
          .bind(
            h.day_utc,
            h.hour_utc,
            h.requests,
            h.d1_queries,
            h.rows_read,
            h.rows_written,
            h.cache_hits,
            h.snapshot_hits,
            h.d1_hits,
            h.errors_4xx,
            h.errors_5xx,
            h.quota_blocks,
            h.total_ms,
            h.max_ms,
            nowSec
          )
      );
    }

    for (const r of routeSnap.values()) {
      stmts.push(
        rawDb
          .prepare(
            `INSERT INTO server_telemetry_routes
               (day_utc, route, requests, d1_queries, rows_read, rows_written, cache_hits, snapshot_hits, errors, total_ms, max_ms, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(day_utc, route) DO UPDATE SET
               requests = requests + excluded.requests,
               d1_queries = d1_queries + excluded.d1_queries,
               rows_read = rows_read + excluded.rows_read,
               rows_written = rows_written + excluded.rows_written,
               cache_hits = cache_hits + excluded.cache_hits,
               snapshot_hits = snapshot_hits + excluded.snapshot_hits,
               errors = errors + excluded.errors,
               total_ms = total_ms + excluded.total_ms,
               max_ms = MAX(max_ms, excluded.max_ms),
               updated_at = excluded.updated_at`
          )
          .bind(
            r.day_utc,
            r.route,
            r.requests,
            r.d1_queries,
            r.rows_read,
            r.rows_written,
            r.cache_hits,
            r.snapshot_hits,
            r.errors,
            r.total_ms,
            r.max_ms,
            nowSec
          )
      );
    }

    for (let i = 0; i < stmts.length; i += 60) {
      await rawDb.batch(stmts.slice(i, i + 60));
    }
    lastFlushAt = Date.now();
    return { flushed: true, rows: stmts.length };
  } catch (err) {
    if (isD1QuotaError(err)) {
      markD1QuotaBlocked(err);
    }
    // Restore unflushed deltas so telemetry stays accurate in memory
    for (const [k, v] of hourlySnap.entries()) {
      const cur = pendingHourly.get(k);
      if (!cur) pendingHourly.set(k, v);
      else {
        cur.requests += v.requests;
        cur.d1_queries += v.d1_queries;
        cur.rows_read += v.rows_read;
        cur.rows_written += v.rows_written;
        cur.cache_hits += v.cache_hits;
        cur.snapshot_hits += v.snapshot_hits;
        cur.d1_hits += v.d1_hits;
        cur.errors_4xx += v.errors_4xx;
        cur.errors_5xx += v.errors_5xx;
        cur.quota_blocks += v.quota_blocks;
        cur.total_ms += v.total_ms;
        cur.max_ms = Math.max(cur.max_ms, v.max_ms);
      }
    }
    for (const [k, v] of routeSnap.entries()) {
      const cur = pendingRoutes.get(k);
      if (!cur) pendingRoutes.set(k, v);
      else {
        cur.requests += v.requests;
        cur.d1_queries += v.d1_queries;
        cur.rows_read += v.rows_read;
        cur.rows_written += v.rows_written;
        cur.cache_hits += v.cache_hits;
        cur.snapshot_hits += v.snapshot_hits;
        cur.errors += v.errors;
        cur.total_ms += v.total_ms;
        cur.max_ms = Math.max(cur.max_ms, v.max_ms);
      }
    }
    pendingRequestsCount += countSnap;
    return { flushed: false, rows: 0 };
  } finally {
    flushInProgress = false;
  }
}

function emptyTotals(): TelemetrySummaryTotals {
  return {
    requests: 0,
    d1_queries: 0,
    rows_read: 0,
    rows_written: 0,
    cache_hits: 0,
    snapshot_hits: 0,
    d1_hits: 0,
    errors_4xx: 0,
    errors_5xx: 0,
    quota_blocks: 0,
    avg_ms: 0,
    max_ms: 0,
    cache_hit_pct: 0,
    reads_per_req: 0,
  };
}

function finalizeTotals(
  raw: Omit<TelemetrySummaryTotals, 'avg_ms' | 'cache_hit_pct' | 'reads_per_req'> & { total_ms: number }
): TelemetrySummaryTotals {
  const reqs = raw.requests;
  const shielded = raw.cache_hits + raw.snapshot_hits;
  return {
    requests: reqs,
    d1_queries: raw.d1_queries,
    rows_read: raw.rows_read,
    rows_written: raw.rows_written,
    cache_hits: raw.cache_hits,
    snapshot_hits: raw.snapshot_hits,
    d1_hits: raw.d1_hits,
    errors_4xx: raw.errors_4xx,
    errors_5xx: raw.errors_5xx,
    quota_blocks: raw.quota_blocks,
    avg_ms: reqs > 0 ? Math.round(raw.total_ms / reqs) : 0,
    max_ms: raw.max_ms,
    cache_hit_pct: reqs > 0 ? Math.round((shielded / reqs) * 1000) / 10 : 0,
    reads_per_req: reqs > 0 ? Math.round((raw.rows_read / reqs) * 10) / 10 : 0,
  };
}

export async function buildAdminOverview(
  rawDb: D1Database,
  assets: Fetcher,
  range: TelemetryRange,
  workerColo = ''
): Promise<Record<string, unknown>> {
  if (!isD1QuotaBlocked()) {
    await maybeFlushTelemetry(rawDb, false);
  }

  const now = new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const todayUtc = todayDayKey();
  const nextMidnightUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0);
  const utcResetInSec = Math.max(0, Math.floor((nextMidnightUtc - now.getTime()) / 1000));

  const currentHourMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours());
  const daysSpan = range === '30d' ? 30 : range === '7d' ? 7 : 2;
  const minDate = new Date(
    range === '24h'
      ? currentHourMs - 23 * 3_600_000
      : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (daysSpan - 1))
  );
  const minDayUtc = minDate.toISOString().slice(0, 10);

  let degraded = isD1QuotaBlocked();
  let hourlyRows: HourlyDelta[] = [];
  let routeRows: RouteDelta[] = [];

  if (!degraded) {
    try {
      const [hRes, rRes] = await rawDb.batch([
        rawDb
          .prepare('SELECT * FROM server_telemetry_hourly WHERE day_utc >= ? ORDER BY day_utc ASC, hour_utc ASC')
          .bind(minDayUtc),
        rawDb
          .prepare('SELECT * FROM server_telemetry_routes WHERE day_utc >= ?')
          .bind(minDayUtc),
      ]);
      hourlyRows = (hRes?.results || []) as unknown as HourlyDelta[];
      routeRows = (rRes?.results || []) as unknown as RouteDelta[];
    } catch (err) {
      if (isD1QuotaError(err)) {
        markD1QuotaBlocked(err);
        degraded = true;
      } else {
        throw err;
      }
    }
  }

  // Merge any unflushed isolate deltas (non-empty when D1 is quota-blocked or flush was skipped)
  const hourlyMap = new Map<string, HourlyDelta>();
  for (const row of hourlyRows) {
    hourlyMap.set(`${row.day_utc}|${Number(row.hour_utc)}`, {
      day_utc: String(row.day_utc),
      hour_utc: Number(row.hour_utc),
      requests: Number(row.requests || 0),
      d1_queries: Number(row.d1_queries || 0),
      rows_read: Number(row.rows_read || 0),
      rows_written: Number(row.rows_written || 0),
      cache_hits: Number(row.cache_hits || 0),
      snapshot_hits: Number(row.snapshot_hits || 0),
      d1_hits: Number(row.d1_hits || 0),
      errors_4xx: Number(row.errors_4xx || 0),
      errors_5xx: Number(row.errors_5xx || 0),
      quota_blocks: Number(row.quota_blocks || 0),
      total_ms: Number(row.total_ms || 0),
      max_ms: Number(row.max_ms || 0),
    });
  }
  for (const [k, p] of pendingHourly.entries()) {
    if (p.day_utc < minDayUtc) continue;
    const cur = hourlyMap.get(k);
    if (!cur) {
      hourlyMap.set(k, { ...p });
    } else {
      cur.requests += p.requests;
      cur.d1_queries += p.d1_queries;
      cur.rows_read += p.rows_read;
      cur.rows_written += p.rows_written;
      cur.cache_hits += p.cache_hits;
      cur.snapshot_hits += p.snapshot_hits;
      cur.d1_hits += p.d1_hits;
      cur.errors_4xx += p.errors_4xx;
      cur.errors_5xx += p.errors_5xx;
      cur.quota_blocks += p.quota_blocks;
      cur.total_ms += p.total_ms;
      cur.max_ms = Math.max(cur.max_ms, p.max_ms);
    }
  }

  const routeMap = new Map<string, RouteDelta>();
  const ingestRoute = (row: RouteDelta) => {
    if (row.day_utc < minDayUtc) return;
    const cur = routeMap.get(row.route);
    if (!cur) {
      routeMap.set(row.route, {
        day_utc: row.day_utc,
        route: row.route,
        requests: Number(row.requests || 0),
        d1_queries: Number(row.d1_queries || 0),
        rows_read: Number(row.rows_read || 0),
        rows_written: Number(row.rows_written || 0),
        cache_hits: Number(row.cache_hits || 0),
        snapshot_hits: Number(row.snapshot_hits || 0),
        errors: Number(row.errors || 0),
        total_ms: Number(row.total_ms || 0),
        max_ms: Number(row.max_ms || 0),
      });
    } else {
      cur.requests += Number(row.requests || 0);
      cur.d1_queries += Number(row.d1_queries || 0);
      cur.rows_read += Number(row.rows_read || 0);
      cur.rows_written += Number(row.rows_written || 0);
      cur.cache_hits += Number(row.cache_hits || 0);
      cur.snapshot_hits += Number(row.snapshot_hits || 0);
      cur.errors += Number(row.errors || 0);
      cur.total_ms += Number(row.total_ms || 0);
      cur.max_ms = Math.max(cur.max_ms, Number(row.max_ms || 0));
    }
  };
  for (const row of routeRows) ingestRoute(row);
  for (const row of pendingRoutes.values()) ingestRoute(row);

  // Build contiguous time series + today_utc summary + period summary
  const todayAcc = {
    ...emptyTotals(),
    total_ms: 0,
  };
  for (const row of hourlyMap.values()) {
    if (row.day_utc === todayUtc) {
      todayAcc.requests += row.requests;
      todayAcc.d1_queries += row.d1_queries;
      todayAcc.rows_read += row.rows_read;
      todayAcc.rows_written += row.rows_written;
      todayAcc.cache_hits += row.cache_hits;
      todayAcc.snapshot_hits += row.snapshot_hits;
      todayAcc.d1_hits += row.d1_hits;
      todayAcc.errors_4xx += row.errors_4xx;
      todayAcc.errors_5xx += row.errors_5xx;
      todayAcc.quota_blocks += row.quota_blocks;
      todayAcc.total_ms += row.total_ms;
      todayAcc.max_ms = Math.max(todayAcc.max_ms, row.max_ms);
    }
  }

  const series: Array<Record<string, unknown>> = [];
  const periodAcc = {
    ...emptyTotals(),
    total_ms: 0,
  };

  if (range === '24h') {
    for (let i = 23; i >= 0; i--) {
      const slotMs = currentHourMs - i * 3_600_000;
      const d = new Date(slotMs);
      const day = d.toISOString().slice(0, 10);
      const hr = d.getUTCHours();
      const row = hourlyMap.get(`${day}|${hr}`);
      const reqs = row ? row.requests : 0;
      const shielded = row ? row.cache_hits + row.snapshot_hits : 0;
      const errs = row ? row.errors_4xx + row.errors_5xx : 0;
      if (row) {
        periodAcc.requests += row.requests;
        periodAcc.d1_queries += row.d1_queries;
        periodAcc.rows_read += row.rows_read;
        periodAcc.rows_written += row.rows_written;
        periodAcc.cache_hits += row.cache_hits;
        periodAcc.snapshot_hits += row.snapshot_hits;
        periodAcc.d1_hits += row.d1_hits;
        periodAcc.errors_4xx += row.errors_4xx;
        periodAcc.errors_5xx += row.errors_5xx;
        periodAcc.quota_blocks += row.quota_blocks;
        periodAcc.total_ms += row.total_ms;
        periodAcc.max_ms = Math.max(periodAcc.max_ms, row.max_ms);
      }
      series.push({
        ts: Math.floor(slotMs / 1000),
        day_utc: day,
        hour_utc: hr,
        label: `${String(hr).padStart(2, '0')}:00`,
        requests: reqs,
        d1_queries: row ? row.d1_queries : 0,
        rows_read: row ? row.rows_read : 0,
        rows_written: row ? row.rows_written : 0,
        cache_hits: row ? row.cache_hits : 0,
        snapshot_hits: row ? row.snapshot_hits : 0,
        d1_hits: row ? row.d1_hits : 0,
        errors: errs,
        avg_ms: reqs > 0 && row ? Math.round(row.total_ms / reqs) : 0,
        max_ms: row ? row.max_ms : 0,
        cache_hit_pct: reqs > 0 ? Math.round((shielded / reqs) * 1000) / 10 : 0,
      });
    }
  } else {
    const byDay = new Map<string, HourlyDelta>();
    for (const row of hourlyMap.values()) {
      const cur = byDay.get(row.day_utc) ?? {
        day_utc: row.day_utc,
        hour_utc: 0,
        requests: 0,
        d1_queries: 0,
        rows_read: 0,
        rows_written: 0,
        cache_hits: 0,
        snapshot_hits: 0,
        d1_hits: 0,
        errors_4xx: 0,
        errors_5xx: 0,
        quota_blocks: 0,
        total_ms: 0,
        max_ms: 0,
      };
      cur.requests += row.requests;
      cur.d1_queries += row.d1_queries;
      cur.rows_read += row.rows_read;
      cur.rows_written += row.rows_written;
      cur.cache_hits += row.cache_hits;
      cur.snapshot_hits += row.snapshot_hits;
      cur.d1_hits += row.d1_hits;
      cur.errors_4xx += row.errors_4xx;
      cur.errors_5xx += row.errors_5xx;
      cur.quota_blocks += row.quota_blocks;
      cur.total_ms += row.total_ms;
      cur.max_ms = Math.max(cur.max_ms, row.max_ms);
      byDay.set(row.day_utc, cur);
    }

    const totalDays = range === '30d' ? 30 : 7;
    for (let i = totalDays - 1; i >= 0; i--) {
      const slotMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i);
      const d = new Date(slotMs);
      const day = d.toISOString().slice(0, 10);
      const row = byDay.get(day);
      const reqs = row ? row.requests : 0;
      const shielded = row ? row.cache_hits + row.snapshot_hits : 0;
      const errs = row ? row.errors_4xx + row.errors_5xx : 0;
      if (row) {
        periodAcc.requests += row.requests;
        periodAcc.d1_queries += row.d1_queries;
        periodAcc.rows_read += row.rows_read;
        periodAcc.rows_written += row.rows_written;
        periodAcc.cache_hits += row.cache_hits;
        periodAcc.snapshot_hits += row.snapshot_hits;
        periodAcc.d1_hits += row.d1_hits;
        periodAcc.errors_4xx += row.errors_4xx;
        periodAcc.errors_5xx += row.errors_5xx;
        periodAcc.quota_blocks += row.quota_blocks;
        periodAcc.total_ms += row.total_ms;
        periodAcc.max_ms = Math.max(periodAcc.max_ms, row.max_ms);
      }
      series.push({
        ts: Math.floor(slotMs / 1000),
        day_utc: day,
        hour_utc: 0,
        label: `${day.slice(8, 10)}.${day.slice(5, 7)}`,
        requests: reqs,
        d1_queries: row ? row.d1_queries : 0,
        rows_read: row ? row.rows_read : 0,
        rows_written: row ? row.rows_written : 0,
        cache_hits: row ? row.cache_hits : 0,
        snapshot_hits: row ? row.snapshot_hits : 0,
        d1_hits: row ? row.d1_hits : 0,
        errors: errs,
        avg_ms: reqs > 0 && row ? Math.round(row.total_ms / reqs) : 0,
        max_ms: row ? row.max_ms : 0,
        cache_hit_pct: reqs > 0 ? Math.round((shielded / reqs) * 1000) / 10 : 0,
      });
    }
  }

  const routes = [...routeMap.values()]
    .map((r) => {
      const shielded = r.cache_hits + r.snapshot_hits;
      return {
        route: r.route,
        requests: r.requests,
        d1_queries: r.d1_queries,
        rows_read: r.rows_read,
        rows_written: r.rows_written,
        reads_per_req: r.requests > 0 ? Math.round((r.rows_read / r.requests) * 10) / 10 : 0,
        cache_hit_pct: r.requests > 0 ? Math.round((shielded / r.requests) * 1000) / 10 : 0,
        avg_ms: r.requests > 0 ? Math.round(r.total_ms / r.requests) : 0,
        max_ms: r.max_ms,
        errors: r.errors,
      };
    })
    .sort((a, b) => b.rows_read - a.rows_read || b.requests - a.requests);

  // Load catalog summary cleanly without blowing D1 quota
  let metaSummary: Awaited<ReturnType<typeof loadFastMetaSummary>>;
  if (!degraded) {
    try {
      metaSummary = await loadFastMetaSummary(rawDb);
    } catch (err) {
      if (isD1QuotaError(err)) {
        markD1QuotaBlocked(err);
        degraded = true;
        metaSummary = await loadMetaFromSnapshot(assets);
      } else {
        metaSummary = await loadMetaFromSnapshot(assets);
      }
    }
  } else {
    metaSummary = await loadMetaFromSnapshot(assets);
  }

  const quota = getD1QuotaStatus();
  const cacheStats = workerCache.stats();

  return {
    ok: true,
    range,
    now_utc: now.toISOString(),
    today_utc_key: todayUtc,
    utc_reset_in_sec: utcResetInSec,
    degraded_mode: degraded || quota.blocked,
    limits: CLOUDFLARE_FREE_LIMITS,
    today_utc: finalizeTotals(todayAcc),
    period: finalizeTotals(periodAcc),
    series,
    routes,
    recent_requests: recentRequests.slice(0, 50),
    runtime: {
      isolate_started_at: isolateStartedAt,
      isolate_uptime_sec: Math.max(0, nowSec - isolateStartedAt),
      isolate_requests: isolateRequests,
      isolate_d1_queries: isolateD1Queries,
      isolate_rows_read: isolateRowsRead,
      isolate_rows_written: isolateRowsWritten,
      pending_flush_requests: pendingRequestsCount,
      cache_entries: cacheStats.entries,
      cache_max_entries: cacheStats.max_entries,
      db_size_bytes: latestDbSizeBytes,
      d1_colo: latestD1Colo,
      worker_colo: workerColo,
      quota,
    },
    catalog_health: {
      total_in_stock: metaSummary.totalInStock,
      pc_in_stock: metaSummary.pcInStock,
      stores_count: metaSummary.stores.length,
      last_sync: metaSummary.lastSync,
    },
  };
}
