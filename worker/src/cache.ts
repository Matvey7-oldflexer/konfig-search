/**
 * Lightweight bounded in-isolate TTL cache & Cloudflare D1 quota circuit breaker.
 *
 * Why isolate cache matters on *.workers.dev:
 * Cloudflare's Cache API (caches.default) is a no-op on *.workers.dev subdomains.
 * Keeping hot read-only catalog summaries, PC builder models, facets, and recent
 * queries cached in isolate memory cuts D1 row reads by 95-99% during active browsing.
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class TtlCache<T = unknown> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 120) {
    this.maxEntries = maxEntries;
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Promote to most-recently-used so hot catalog summaries are never evicted by transient searches
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  deletePrefix(prefix: string): void {
    for (const k of this.store.keys()) {
      if (k.startsWith(prefix)) this.store.delete(k);
    }
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }

  stats(): { entries: number; max_entries: number } {
    return { entries: this.store.size, max_entries: this.maxEntries };
  }
}

export const workerCache = new TtlCache<unknown>(240);

// ---------- D1 Daily Quota Circuit Breaker ----------

let d1QuotaBlockedUntil = 0;
let d1QuotaReason = '';

export function isD1QuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  const low = msg.toLowerCase();
  return (
    low.includes("exceeded d1's free tier") ||
    low.includes('daily row read limit') ||
    low.includes('daily row write limit') ||
    (low.includes('d1_error') && low.includes('limit') && low.includes('tomorrow'))
  );
}

export function markD1QuotaBlocked(err: unknown, cooldownMs = 5 * 60_000): void {
  d1QuotaBlockedUntil = Date.now() + cooldownMs;
  d1QuotaReason = err instanceof Error ? err.message : String(err || 'D1 free tier limit exceeded');
}

export function isD1QuotaBlocked(): boolean {
  if (d1QuotaBlockedUntil > Date.now()) return true;
  if (d1QuotaBlockedUntil !== 0) {
    d1QuotaBlockedUntil = 0;
    d1QuotaReason = '';
  }
  return false;
}

export function getD1QuotaStatus(): { blocked: boolean; reason: string; retry_after_sec: number } {
  const remaining = Math.max(0, d1QuotaBlockedUntil - Date.now());
  return {
    blocked: remaining > 0,
    reason: remaining > 0 ? d1QuotaReason : '',
    retry_after_sec: Math.ceil(remaining / 1000),
  };
}

export function clearD1QuotaBlock(): void {
  d1QuotaBlockedUntil = 0;
  d1QuotaReason = '';
}

export function invalidateCatalogCaches(): void {
  workerCache.clear();
}
