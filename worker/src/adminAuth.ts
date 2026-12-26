import { isD1QuotaBlocked, isD1QuotaError, markD1QuotaBlocked, workerCache } from './cache';
import { ensureOwnerSeeded } from './telemetry';

export const ADMIN_COOKIE_NAME = 'konfig_admin_dev';
const DEVICE_CACHE_TTL_MS = 5 * 60_000;
const NEGATIVE_AUTH_CACHE_TTL_MS = 60_000;
const TOUCH_THROTTLE_MS = 15 * 60_000;
const RATE_LIMIT_MAX_FAILS = 8;
const RATE_LIMIT_WINDOW_MS = 15 * 60_000;
const MAX_TRACKED_IPS = 500;

export interface AdminDeviceSession {
  id: string;
  label: string;
  role: 'owner' | 'admin';
  is_owner: boolean;
  last_city?: string;
  last_seen_at?: number;
}

export interface AdminDevicePublicInfo {
  id: string;
  label: string;
  role: 'owner' | 'admin';
  is_owner: boolean;
  user_agent: string;
  last_ip: string;
  last_city: string;
  created_at: number;
  last_seen_at: number;
}

interface FailAttemptState {
  count: number;
  resetAt: number;
}

const failedAuthAttempts = new Map<string, FailAttemptState>();
const lastTouchAt = new Map<string, number>();

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0 && ab.length > 0;
}

function randomHex(byteCount = 32): string {
  const buf = new Uint8Array(byteCount);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomUrlSafeCode(byteCount = 16): string {
  const buf = new Uint8Array(byteCount);
  crypto.getRandomValues(buf);
  let bin = '';
  for (const b of buf) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function getEnvString(env: Env, key: string): string {
  const val = Reflect.get(env, key);
  return typeof val === 'string' ? val.trim() : '';
}

function getOwnerConfig(env: Env): { hash: string; label: string } {
  return {
    hash: getEnvString(env, 'ADMIN_OWNER_TOKEN_HASH').toLowerCase(),
    label: getEnvString(env, 'ADMIN_OWNER_LABEL') || 'Основной ПК владельца',
  };
}

export function isAllowedAdminOrigin(request: Request): boolean {
  const secFetchSite = (request.headers.get('Sec-Fetch-Site') || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') return false;
  const origin = (request.headers.get('Origin') || '').trim();
  if (!origin) return true;
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function maskClientIp(ip: string): string {
  const clean = ip.trim();
  if (!clean) return '';
  if (clean.includes('.')) {
    const parts = clean.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.*`;
  }
  if (clean.includes(':')) {
    const parts = clean.split(':').filter(Boolean);
    return `${parts.slice(0, 3).join(':')}::*`;
  }
  return clean.slice(0, 16);
}

export function parseClientDeviceLabel(ua: string): string {
  const s = (ua || '').toLowerCase();
  let os = 'Устройство';
  if (s.includes('windows')) os = 'Windows';
  else if (s.includes('iphone')) os = 'iPhone';
  else if (s.includes('ipad')) os = 'iPad';
  else if (s.includes('android')) os = 'Android';
  else if (s.includes('mac os') || s.includes('macintosh')) os = 'macOS';
  else if (s.includes('linux')) os = 'Linux';

  let browser = '';
  if (s.includes('edg/')) browser = 'Edge';
  else if (s.includes('opr/') || s.includes('opera')) browser = 'Opera';
  else if (s.includes('yabrowser')) browser = 'Яндекс Браузер';
  else if (s.includes('chrome/') || s.includes('crios/')) browser = 'Chrome';
  else if (s.includes('firefox/') || s.includes('fxios/')) browser = 'Firefox';
  else if (s.includes('safari/')) browser = 'Safari';

  return browser ? `${os}, ${browser}` : os;
}

export function extractAdminToken(request: Request): string {
  const auth = request.headers.get('Authorization') || '';
  if (/^bearer\s+/i.test(auth)) {
    const tok = auth.replace(/^bearer\s+/i, '').trim();
    if (tok) return tok;
  }
  const cookieHeader = request.headers.get('Cookie') || '';
  if (!cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name !== ADMIN_COOKIE_NAME) continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return '';
}

export function buildAdminCookieHeader(token: string, requestUrl: string, clear = false): string {
  let isLocal = false;
  try {
    const u = new URL(requestUrl);
    isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  } catch {
    isLocal = false;
  }
  const parts = [
    `${ADMIN_COOKIE_NAME}=${clear ? '' : encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${clear ? 0 : 31_536_000}`,
  ];
  if (!isLocal) parts.push('Secure');
  return parts.join('; ');
}

function getClientIp(request: Request): string {
  const cfIp = (request.headers.get('CF-Connecting-IP') || '').trim();
  if (cfIp) return cfIp.slice(0, 64);
  try {
    const u = new URL(request.url);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') {
      return (request.headers.get('X-Forwarded-For')?.split(',')[0] || 'local').trim().slice(0, 64);
    }
  } catch {
    // ignore
  }
  return 'unknown';
}

function checkRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const cur = failedAuthAttempts.get(ip);
  if (!cur) return { allowed: true, retryAfterSec: 0 };
  if (Date.now() > cur.resetAt) {
    failedAuthAttempts.delete(ip);
    return { allowed: true, retryAfterSec: 0 };
  }
  if (cur.count >= RATE_LIMIT_MAX_FAILS) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((cur.resetAt - Date.now()) / 1000)) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordFailedAttempt(ip: string): void {
  const now = Date.now();
  const cur = failedAuthAttempts.get(ip);
  if (!cur || now > cur.resetAt) {
    if (failedAuthAttempts.size >= MAX_TRACKED_IPS && !failedAuthAttempts.has(ip)) {
      const oldest = failedAuthAttempts.keys().next().value;
      if (oldest !== undefined) failedAuthAttempts.delete(oldest);
    }
    failedAuthAttempts.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    cur.count += 1;
  }
}

function clearFailedAttempts(ip: string): void {
  failedAuthAttempts.delete(ip);
}

async function touchDeviceActivity(
  rawDb: D1Database,
  deviceId: string,
  request: Request,
  ownerHash: string,
  ownerLabel: string
): Promise<void> {
  if (isD1QuotaBlocked()) return;
  const now = Date.now();
  const prev = lastTouchAt.get(deviceId) || 0;
  if (now - prev < TOUCH_THROTTLE_MS) return;
  if (lastTouchAt.size >= MAX_TRACKED_IPS && !lastTouchAt.has(deviceId)) {
    const oldest = lastTouchAt.keys().next().value;
    if (oldest !== undefined) lastTouchAt.delete(oldest);
  }
  lastTouchAt.set(deviceId, now);

  try {
    await ensureOwnerSeeded(rawDb, ownerHash, ownerLabel);
    const cf = request.cf as { city?: string } | undefined;
    const city = String(cf?.city || '').slice(0, 64);
    const ua = (request.headers.get('User-Agent') || '').slice(0, 220);
    const maskedIp = maskClientIp(getClientIp(request));
    const nowSec = Math.floor(now / 1000);
    await rawDb
      .prepare(
        `UPDATE admin_devices
         SET last_seen_at = ?,
             user_agent = CASE WHEN ? != '' THEN ? ELSE user_agent END,
             last_city = CASE WHEN ? != '' THEN ? ELSE last_city END,
             last_ip = CASE WHEN ? != '' THEN ? ELSE last_ip END
         WHERE id = ? AND revoked_at = 0`
      )
      .bind(nowSec, ua, ua, city, city, maskedIp, maskedIp, deviceId)
      .run();
  } catch (err) {
    if (isD1QuotaError(err)) markD1QuotaBlocked(err);
  }
}

export async function authenticateAdminRequest(
  request: Request,
  rawDb: D1Database,
  env: Env,
  ctx?: ExecutionContext
): Promise<AdminDeviceSession | null> {
  const token = extractAdminToken(request);
  if (!token) return null; // Zero D1 reads for regular visitors

  const tokenHash = await sha256Hex(token);
  const { hash: ownerHash, label: ownerLabel } = getOwnerConfig(env);

  if (ownerHash && constantTimeEqual(tokenHash, ownerHash)) {
    const session: AdminDeviceSession = {
      id: 'owner_primary',
      label: ownerLabel,
      role: 'owner',
      is_owner: true,
    };
    const touchPromise = touchDeviceActivity(rawDb, 'owner_primary', request, ownerHash, ownerLabel);
    if (ctx) ctx.waitUntil(touchPromise.catch(() => {}));
    else await touchPromise;
    return session;
  }

  const cacheKey = `admin_dev:${tokenHash}`;
  const cached = workerCache.get(cacheKey) as AdminDeviceSession | null | undefined;
  if (cached !== undefined) {
    if (!cached) return null;
    const touchPromise = touchDeviceActivity(rawDb, cached.id, request, ownerHash, ownerLabel);
    if (ctx) ctx.waitUntil(touchPromise.catch(() => {}));
    else await touchPromise;
    return cached;
  }

  if (isD1QuotaBlocked()) return null;

  try {
    await ensureOwnerSeeded(rawDb, ownerHash, ownerLabel);
    const row = await rawDb
      .prepare('SELECT id, label, role, is_owner, last_city, last_seen_at FROM admin_devices WHERE token_hash = ? AND revoked_at = 0 LIMIT 1')
      .bind(tokenHash)
      .first<{ id: string; label: string; role: string; is_owner: number; last_city: string; last_seen_at: number }>();

    if (!row) {
      // Negative-cache invalid tokens briefly so brute-force cookies do not hammer D1
      workerCache.set(cacheKey, null, NEGATIVE_AUTH_CACHE_TTL_MS);
      return null;
    }

    const session: AdminDeviceSession = {
      id: String(row.id),
      label: String(row.label),
      role: row.is_owner ? 'owner' : 'admin',
      is_owner: Boolean(row.is_owner),
      last_city: row.last_city || '',
      last_seen_at: Number(row.last_seen_at || 0),
    };
    workerCache.set(cacheKey, session, DEVICE_CACHE_TTL_MS);
    const touchPromise = touchDeviceActivity(rawDb, session.id, request, ownerHash, ownerLabel);
    if (ctx) ctx.waitUntil(touchPromise.catch(() => {}));
    else await touchPromise;
    return session;
  } catch (err) {
    if (isD1QuotaError(err)) {
      markD1QuotaBlocked(err);
      return null;
    }
    throw err;
  }
}

export async function activateAdminDevice(
  request: Request,
  rawDb: D1Database,
  env: Env,
  body: Record<string, unknown>
): Promise<
  | { ok: true; status: 200; cookieToken: string; device: AdminDeviceSession }
  | { ok: false; status: number; error: string }
> {
  const ip = getClientIp(request);
  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    return {
      ok: false,
      status: 429,
      error: `Слишком много неудачных попыток. Повторите через ${Math.ceil(rl.retryAfterSec / 60)} мин.`,
    };
  }

  const rawToken = String(body.token || '').trim();
  const pairCode = String(body.pair_code || '').trim();
  const customLabel = String(body.device_label || '').trim().slice(0, 80);

  if (!rawToken && !pairCode) {
    return { ok: false, status: 400, error: 'Укажите ключ администратора или код привязки' };
  }

  const { hash: ownerHash, label: ownerLabel } = getOwnerConfig(env);
  const cf = request.cf as { city?: string } | undefined;
  const city = String(cf?.city || '').slice(0, 64);
  const ua = (request.headers.get('User-Agent') || '').slice(0, 220);
  const maskedIp = maskClientIp(ip);
  const nowSec = Math.floor(Date.now() / 1000);

  if (rawToken) {
    const tokenHash = await sha256Hex(rawToken);
    if (ownerHash && constantTimeEqual(tokenHash, ownerHash)) {
      clearFailedAttempts(ip);
      if (!isD1QuotaBlocked()) {
        try {
          await ensureOwnerSeeded(rawDb, ownerHash, ownerLabel);
          await rawDb
            .prepare(
              `INSERT INTO admin_devices (id, label, token_hash, role, is_owner, user_agent, last_ip, last_city, created_at, last_seen_at, revoked_at)
               VALUES ('owner_primary', ?, ?, 'owner', 1, ?, ?, ?, ?, ?, 0)
               ON CONFLICT(id) DO UPDATE SET
                 label = excluded.label,
                 token_hash = excluded.token_hash,
                 role = 'owner',
                 is_owner = 1,
                 user_agent = CASE WHEN excluded.user_agent != '' THEN excluded.user_agent ELSE admin_devices.user_agent END,
                 last_ip = CASE WHEN excluded.last_ip != '' THEN excluded.last_ip ELSE admin_devices.last_ip END,
                 last_city = CASE WHEN excluded.last_city != '' THEN excluded.last_city ELSE admin_devices.last_city END,
                 last_seen_at = excluded.last_seen_at,
                 revoked_at = 0`
            )
            .bind(ownerLabel, ownerHash, ua, maskedIp, city, nowSec, nowSec)
            .run();
          lastTouchAt.set('owner_primary', Date.now());
        } catch (err) {
          if (isD1QuotaError(err)) markD1QuotaBlocked(err);
        }
      }
      return {
        ok: true,
        status: 200,
        cookieToken: rawToken,
        device: {
          id: 'owner_primary',
          label: ownerLabel,
          role: 'owner',
          is_owner: true,
          last_city: city,
          last_seen_at: nowSec,
        },
      };
    }

    if (!isD1QuotaBlocked()) {
      try {
        await ensureOwnerSeeded(rawDb, ownerHash, ownerLabel);
        const existing = await rawDb
          .prepare('SELECT id, label, role, is_owner FROM admin_devices WHERE token_hash = ? AND revoked_at = 0 LIMIT 1')
          .bind(tokenHash)
          .first<{ id: string; label: string; role: string; is_owner: number }>();

        if (existing) {
          clearFailedAttempts(ip);
          await rawDb
            .prepare(
              `UPDATE admin_devices
               SET last_seen_at = ?,
                   user_agent = CASE WHEN ? != '' THEN ? ELSE user_agent END,
                   last_city = CASE WHEN ? != '' THEN ? ELSE last_city END,
                   last_ip = CASE WHEN ? != '' THEN ? ELSE last_ip END
               WHERE id = ?`
            )
            .bind(nowSec, ua, ua, city, city, maskedIp, maskedIp, existing.id)
            .run();
          const devSession: AdminDeviceSession = {
            id: String(existing.id),
            label: String(existing.label),
            role: existing.is_owner ? 'owner' : 'admin',
            is_owner: Boolean(existing.is_owner),
            last_city: city,
            last_seen_at: nowSec,
          };
          workerCache.set(`admin_dev:${tokenHash}`, devSession, DEVICE_CACHE_TTL_MS);
          return { ok: true, status: 200, cookieToken: rawToken, device: devSession };
        }
      } catch (err) {
        if (isD1QuotaError(err)) {
          markD1QuotaBlocked(err);
          return {
            ok: false,
            status: 503,
            error: 'D1 временно в режиме чтения до 00:00 UTC — проверьте ключ владельца.',
          };
        }
        throw err;
      }
    }

    recordFailedAttempt(ip);
    return { ok: false, status: 401, error: 'Неверный ключ администратора или устройство отозвано' };
  }

  // Pair code activation path
  if (isD1QuotaBlocked()) {
    return {
      ok: false,
      status: 503,
      error: 'База данных D1 временно в режиме чтения до 00:00 UTC — привязка новых устройств недоступна до сброса квоты.',
    };
  }

  try {
    await ensureOwnerSeeded(rawDb, ownerHash, ownerLabel);
    const codeHash = await sha256Hex(pairCode);
    const row = await rawDb
      .prepare('SELECT code_hash, label, expires_at, used_at FROM admin_pair_codes WHERE code_hash = ? LIMIT 1')
      .bind(codeHash)
      .first<{ code_hash: string; label: string; expires_at: number; used_at: number }>();

    if (!row || Number(row.used_at || 0) > 0 || Number(row.expires_at || 0) < nowSec) {
      recordFailedAttempt(ip);
      return { ok: false, status: 401, error: 'Одноразовый код привязки недействителен или истёк' };
    }

    // Atomic single-use claim FIRST to prevent TOCTOU race condition on concurrent pair activations
    const claimRes = await rawDb
      .prepare('UPDATE admin_pair_codes SET used_at = ? WHERE code_hash = ? AND used_at = 0 AND expires_at >= ?')
      .bind(nowSec, codeHash, nowSec)
      .run();

    if (!claimRes?.meta?.changes) {
      recordFailedAttempt(ip);
      return { ok: false, status: 401, error: 'Одноразовый код привязки уже использован или истёк' };
    }

    const newToken = randomHex(32);
    const newHash = await sha256Hex(newToken);
    const newId = `dev_${randomHex(8)}`;
    const deviceLabel = (String(row.label || '').trim() || customLabel || parseClientDeviceLabel(ua)).slice(0, 80);

    await rawDb
      .prepare(
        `INSERT INTO admin_devices (id, label, token_hash, role, is_owner, user_agent, last_ip, last_city, created_at, last_seen_at, revoked_at)
         VALUES (?, ?, ?, 'admin', 0, ?, ?, ?, ?, ?, 0)`
      )
      .bind(newId, deviceLabel, newHash, ua, maskedIp, city, nowSec, nowSec)
      .run();

    workerCache.deletePrefix('admin_dev:');
    clearFailedAttempts(ip);
    const devSession: AdminDeviceSession = {
      id: newId,
      label: deviceLabel,
      role: 'admin',
      is_owner: false,
      last_city: city,
      last_seen_at: nowSec,
    };
    workerCache.set(`admin_dev:${newHash}`, devSession, DEVICE_CACHE_TTL_MS);

    return { ok: true, status: 200, cookieToken: newToken, device: devSession };
  } catch (err) {
    if (isD1QuotaError(err)) {
      markD1QuotaBlocked(err);
      return {
        ok: false,
        status: 503,
        error: 'База данных D1 временно в режиме чтения до 00:00 UTC.',
      };
    }
    throw err;
  }
}

export async function createPairCode(
  rawDb: D1Database,
  createdByLabel: string,
  targetDeviceLabel: string,
  env: Env
): Promise<{ ok: true; code: string; expires_at: number; label: string } | { ok: false; status: number; error: string }> {
  if (isD1QuotaBlocked()) {
    return { ok: false, status: 503, error: 'D1 временно в режиме чтения до 00:00 UTC' };
  }
  const { hash: ownerHash, label: ownerLabel } = getOwnerConfig(env);
  try {
    await ensureOwnerSeeded(rawDb, ownerHash, ownerLabel);
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresAt = nowSec + 15 * 60;
    const code = randomUrlSafeCode(16);
    const codeHash = await sha256Hex(code);
    const label = targetDeviceLabel.trim().slice(0, 80) || 'Новое устройство';

    await rawDb.batch([
      rawDb.prepare('DELETE FROM admin_pair_codes WHERE expires_at < ? OR used_at > 0').bind(nowSec - 3600),
      rawDb
        .prepare('INSERT INTO admin_pair_codes (code_hash, label, created_by, expires_at, used_at) VALUES (?, ?, ?, ?, 0)')
        .bind(codeHash, label, createdByLabel.slice(0, 80), expiresAt),
    ]);

    return { ok: true, code, expires_at: expiresAt, label };
  } catch (err) {
    if (isD1QuotaError(err)) {
      markD1QuotaBlocked(err);
      return { ok: false, status: 503, error: 'D1 временно в режиме чтения до 00:00 UTC' };
    }
    throw err;
  }
}

export async function listAdminDevices(rawDb: D1Database, env: Env): Promise<AdminDevicePublicInfo[]> {
  const { hash: ownerHash, label: ownerLabel } = getOwnerConfig(env);
  const fallbackOwner: AdminDevicePublicInfo[] = ownerHash
    ? [
        {
          id: 'owner_primary',
          label: ownerLabel,
          role: 'owner',
          is_owner: true,
          user_agent: '',
          last_ip: '',
          last_city: '',
          created_at: 0,
          last_seen_at: 0,
        },
      ]
    : [];

  if (isD1QuotaBlocked()) return fallbackOwner;

  try {
    await ensureOwnerSeeded(rawDb, ownerHash, ownerLabel);
    const res = await rawDb
      .prepare(
        `SELECT id, label, role, is_owner, user_agent, last_ip, last_city, created_at, last_seen_at
         FROM admin_devices
         WHERE revoked_at = 0
         ORDER BY is_owner DESC, last_seen_at DESC, created_at ASC`
      )
      .all<Record<string, unknown>>();

    const rows = (res.results || []).map((r) => ({
      id: String(r.id),
      label: String(r.label),
      role: (Number(r.is_owner) ? 'owner' : 'admin') as 'owner' | 'admin',
      is_owner: Boolean(r.is_owner),
      user_agent: String(r.user_agent || ''),
      last_ip: String(r.last_ip || ''),
      last_city: String(r.last_city || ''),
      created_at: Number(r.created_at || 0),
      last_seen_at: Number(r.last_seen_at || 0),
    }));
    return rows.length ? rows : fallbackOwner;
  } catch (err) {
    if (isD1QuotaError(err)) {
      markD1QuotaBlocked(err);
      return fallbackOwner;
    }
    throw err;
  }
}

export async function revokeAdminDevice(
  rawDb: D1Database,
  deviceId: string,
  env: Env
): Promise<{ ok: boolean; status: number; error?: string }> {
  const cleanId = deviceId.trim();
  if (!cleanId || cleanId === 'owner_primary') {
    return { ok: false, status: 400, error: 'Нельзя отозвать основное устройство владельца' };
  }
  if (isD1QuotaBlocked()) {
    return { ok: false, status: 503, error: 'D1 временно в режиме чтения до 00:00 UTC' };
  }

  const { hash: ownerHash, label: ownerLabel } = getOwnerConfig(env);
  try {
    await ensureOwnerSeeded(rawDb, ownerHash, ownerLabel);
    const nowSec = Math.floor(Date.now() / 1000);
    const res = await rawDb
      .prepare('UPDATE admin_devices SET revoked_at = ? WHERE id = ? AND is_owner = 0 AND revoked_at = 0')
      .bind(nowSec, cleanId)
      .run();

    if (!res?.meta?.changes) {
      return { ok: false, status: 404, error: 'Устройство не найдено или защищено от отзыва' };
    }
    workerCache.deletePrefix('admin_dev:');
    return { ok: true, status: 200 };
  } catch (err) {
    if (isD1QuotaError(err)) {
      markD1QuotaBlocked(err);
      return { ok: false, status: 503, error: 'D1 временно в режиме чтения до 00:00 UTC' };
    }
    throw err;
  }
}
