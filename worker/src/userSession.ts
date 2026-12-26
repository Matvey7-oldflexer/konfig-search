const USER_SESSION_COOKIE = 'konfig_user_sid';
const OWNER_KEY_RE = /^usr_[a-zA-Z0-9_-]{8,56}$/;
const TOKEN_HEX_RE = /^[a-f0-9]{32,128}$/i;

export interface UserSessionRecord {
  token_hash: string;
  owner_key: string;
  created_at: number;
  last_seen_at: number;
}

export async function sha256Hex(raw: string): Promise<string> {
  const bytes = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(byteLen: number): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function parseUserSessionCookie(request: Request): string {
  const cookieHeader = request.headers.get('Cookie') || '';
  if (!cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name !== USER_SESSION_COOKIE) continue;
    try {
      const val = decodeURIComponent(part.slice(eq + 1).trim());
      if (TOKEN_HEX_RE.test(val)) return val;
    } catch {
      return '';
    }
  }
  return '';
}

export function buildUserSessionCookieHeader(token: string, requestUrl: string, clear = false): string {
  const isHttps = requestUrl.startsWith('https://');
  const attrs = [
    `${USER_SESSION_COOKIE}=${clear ? '' : encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    clear ? 'Max-Age=0' : 'Max-Age=31536000',
  ];
  if (isHttps) attrs.push('Secure');
  return attrs.join('; ');
}

export function isValidLegacyOwnerKey(raw: unknown): raw is string {
  return typeof raw === 'string' && OWNER_KEY_RE.test(raw.trim());
}

export async function resolveUserSession(request: Request, db: D1Database): Promise<UserSessionRecord | null> {
  const token = parseUserSessionCookie(request);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare('SELECT token_hash, owner_key, created_at, last_seen_at, revoked_at FROM user_sessions WHERE token_hash = ? LIMIT 1')
    .bind(tokenHash)
    .first<{ token_hash: string; owner_key: string; created_at: number; last_seen_at: number; revoked_at: number }>();
  if (!row || Number(row.revoked_at || 0) > 0 || !row.owner_key) return null;
  return {
    token_hash: String(row.token_hash),
    owner_key: String(row.owner_key),
    created_at: Number(row.created_at || 0),
    last_seen_at: Number(row.last_seen_at || 0),
  };
}

export async function createUserSession(
  db: D1Database,
  legacyOwner?: string
): Promise<{ sidToken: string; tokenHash: string; ownerKey: string; migrated: boolean }> {
  const sidToken = randomHex(32);
  const tokenHash = await sha256Hex(sidToken);
  const cleanLegacy = typeof legacyOwner === 'string' ? legacyOwner.trim() : '';
  const migrated = isValidLegacyOwnerKey(cleanLegacy);
  const ownerKey = migrated ? cleanLegacy : `usr_${randomHex(16)}`;
  const now = Date.now() / 1000;
  await db
    .prepare(
      'INSERT INTO user_sessions (token_hash, owner_key, created_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, 0)'
    )
    .bind(tokenHash, ownerKey, now, now)
    .run();
  return { sidToken, tokenHash, ownerKey, migrated };
}

export async function revokeUserSession(request: Request, db: D1Database): Promise<boolean> {
  const token = parseUserSessionCookie(request);
  if (!token) return false;
  const tokenHash = await sha256Hex(token);
  const now = Date.now() / 1000;
  const res = await db
    .prepare('UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at = 0')
    .bind(now, tokenHash)
    .run();
  return Number(res.meta?.changes || 0) > 0;
}
