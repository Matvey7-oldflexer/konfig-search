'use strict';

/**
 * Node preload that retries transient pre-response TLS/socket resets
 * (e.g. ECONNRESET over intermittent VPNs) inside Wrangler's undici.fetch
 * and reuses healthy TLS sockets via keep-alive.
 *
 * Loaded via: node --require scripts/cf-fetch-retry.cjs ...
 */

const RETRY_MARK = Symbol.for('konfig.cfFetchRetryWrapped');

const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ECONNREFUSED',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_SSL_UNEXPECTED_EOF_WHILE_READING',
]);

function getErrorCode(err) {
  let cur = err;
  for (let depth = 0; cur && depth < 5; depth++) {
    if (typeof cur.code === 'string' && cur.code) return cur.code;
    cur = cur.cause;
  }
  return '';
}

function getErrorSummary(err) {
  const code = getErrorCode(err);
  const msg = err && err.message ? String(err.message) : String(err || 'unknown error');
  return code && !msg.includes(code) ? `${code}: ${msg}` : msg;
}

function isRetryableTransportError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.name === 'AbortError') return false;
  const code = getErrorCode(err).toUpperCase();
  if (RETRYABLE_CODES.has(code)) return true;
  let cur = err;
  for (let depth = 0; cur && depth < 5; depth++) {
    const low = String(cur.message || '').toLowerCase();
    if (
      low.includes('before secure tls connection was established') ||
      low.includes('socket disconnected') ||
      low.includes('unexpected eof while reading') ||
      (low.includes('fetch failed') && depth === 0 && Boolean(err.cause))
    ) {
      return true;
    }
    cur = cur.cause;
  }
  return false;
}

function canRetryRequest(input, options) {
  if (options && options.signal && options.signal.aborted) return false;
  if (input && typeof input === 'object' && input.signal && input.signal.aborted) return false;
  if (input && typeof input === 'object' && 'bodyUsed' in input && input.bodyUsed) return false;
  const body = options && options.body;
  if (body && typeof body === 'object' && typeof body.getReader === 'function' && body.locked) {
    return false;
  }
  return true;
}

function extractHostLabel(input) {
  try {
    const raw = typeof input === 'string' ? input : input && input.url ? input.url : String(input || '');
    return new URL(raw).host || raw;
  } catch {
    return 'cloudflare';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function wrapFetch(origFetch) {
  if (typeof origFetch !== 'function' || origFetch[RETRY_MARK]) return origFetch;
  const envAttempts = Number.parseInt(process.env.KONFIG_CF_FETCH_RETRIES || '', 10);
  const maxAttempts = Number.isFinite(envAttempts) && envAttempts >= 1 ? Math.min(envAttempts, 30) : 12;

  const wrapped = async function cfRetryFetch(input, options) {
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await origFetch.call(this, input, options);
      } catch (err) {
        lastErr = err;
        if (attempt >= maxAttempts || !canRetryRequest(input, options) || !isRetryableTransportError(err)) {
          throw err;
        }
        const delayMs = Math.min(250 * attempt, 1500);
        const host = extractHostLabel(input);
        process.stderr.write(
          `[cf-retry] ${getErrorSummary(err)} on ${host} (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms...\n`
        );
        await sleep(delayMs);
      }
    }
    throw lastErr;
  };
  wrapped[RETRY_MARK] = true;
  return wrapped;
}

function patchUndiciModule(undici) {
  if (!undici || typeof undici !== 'object') return undici;
  const hasProxyEnv = Boolean(
    process.env.HTTP_PROXY ||
      process.env.HTTPS_PROXY ||
      process.env.http_proxy ||
      process.env.https_proxy ||
      process.env.ALL_PROXY ||
      process.env.all_proxy
  );
  if (!hasProxyEnv && typeof undici.setGlobalDispatcher === 'function' && typeof undici.Agent === 'function' && !undici[RETRY_MARK]) {
    try {
      undici.setGlobalDispatcher(
        new undici.Agent({
          keepAliveTimeout: 30_000,
          keepAliveMaxTimeout: 60_000,
          connect: { timeout: 10_000 },
        })
      );
      undici[RETRY_MARK] = true;
    } catch {
      // Ignore dispatcher setup issues
    }
  }
  if (typeof undici.fetch === 'function' && !undici.fetch[RETRY_MARK]) {
    undici.fetch = wrapFetch(undici.fetch);
  }
  return undici;
}

(function installCfFetchRetry() {
  const fs = require('fs');
  const Module = require('module');
  const path = require('path');

  // Patch via both canonical realpath (fixes Windows drive-letter casing in require.cache) and script-local resolve
  const candidateTargets = new Set(['undici']);
  try {
    const resolved = require.resolve('undici');
    candidateTargets.add(resolved);
    if (typeof fs.realpathSync?.native === 'function') {
      candidateTargets.add(fs.realpathSync.native(resolved));
    }
  } catch {}
  try {
    const cwdReq = Module.createRequire(path.join(process.cwd(), '__konfig_cwd__.js'));
    const cwdResolved = cwdReq.resolve('undici');
    candidateTargets.add(cwdResolved);
    if (typeof fs.realpathSync?.native === 'function') {
      candidateTargets.add(fs.realpathSync.native(cwdResolved));
    }
  } catch {}

  for (const target of candidateTargets) {
    try {
      patchUndiciModule(require(target));
    } catch {}
  }

  // Ensure any future load of undici (including nested copies or alternate drive-letter case) is also patched
  const origLoad = Module._load;
  if (typeof origLoad === 'function' && !origLoad[RETRY_MARK]) {
    const hookedLoad = function patchedModuleLoad(request, parent, isMain) {
      const mod = origLoad.apply(this, arguments);
      if (request === 'undici' || /(?:^|[\\/])undici(?:[\\/]index\.js)?$/i.test(String(request || ''))) {
        patchUndiciModule(mod);
      }
      return mod;
    };
    hookedLoad[RETRY_MARK] = true;
    Module._load = hookedLoad;
  }

  if (typeof globalThis.fetch === 'function') {
    globalThis.fetch = wrapFetch(globalThis.fetch);
  }
})();
