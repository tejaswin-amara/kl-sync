import Redis from 'ioredis';
import { RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import { isLocalE2ETestMode } from '@/lib/session';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetMs: number;
}

export type StoreMode = 'valkey' | 'upstash' | 'memory' | 'unconfigured';

export interface ValkeyClientLike {
  status?: string;
  set(
    key: string,
    value: string,
    millisecondsToken: 'PX',
    milliseconds: number,
    nx: 'NX'
  ): Promise<'OK' | null | string>;
  getdel(key: string): Promise<string | null>;
  disconnect(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
}

const STORE_TIMEOUT_MS = 1_500;
const CAP_VERIFY_TIMEOUT_MS = 3_000;
const MAX_LIMITER_CACHE = 64;

let valkeyClient: ValkeyClientLike | null = null;
let activeValkeyUrl: string | null = null;
let testClientOverride: ValkeyClientLike | null = null;
const limiterCache = new Map<string, RateLimiterRedis>();

function getValkeyUrl(): string | undefined {
  const url = process.env.VALKEY_URL || process.env.REDIS_URL;
  return url && url.trim().length > 0 ? url.trim() : undefined;
}

function getUpstashConfig(): { url: string; token: string } | null {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL
  )?.trim();
  const token = (
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN
  )?.trim();
  if (!url || !token) return null;
  return { url, token };
}

function shouldPreferUpstashRest(): boolean {
  return Boolean(
    !testClientOverride &&
      !process.env.VALKEY_URL?.trim() &&
      getUpstashConfig()
  );
}

export function hasDistributedStore(): boolean {
  return Boolean(testClientOverride || getValkeyUrl() || getUpstashConfig());
}

export function getStoreMode(): StoreMode {
  if (testClientOverride || process.env.VALKEY_URL?.trim()) return 'valkey';
  if (getUpstashConfig()) return 'upstash';
  if (getValkeyUrl()) return 'valkey';
  if (process.env.NODE_ENV !== 'production' || isLocalE2ETestMode()) {
    return 'memory';
  }
  return 'unconfigured';
}

function getValkeyClient(): ValkeyClientLike | null {
  if (testClientOverride) return testClientOverride;
  if (shouldPreferUpstashRest()) return null;
  const url = getValkeyUrl();
  if (!url) return null;

  if (valkeyClient && activeValkeyUrl === url) {
    return valkeyClient;
  }

  if (valkeyClient) {
    try {
      valkeyClient.disconnect();
    } catch {}
    valkeyClient = null;
    limiterCache.clear();
  }

  const client = new Redis(url, {
    protocol: 2,
    enableOfflineQueue: false,
    connectTimeout: STORE_TIMEOUT_MS,
    commandTimeout: STORE_TIMEOUT_MS,
    maxRetriesPerRequest: 1,
  });

  client.on('error', (error: unknown) => {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.warn('[STORE] Valkey/Redis client error:', message);
  });

  valkeyClient = client as unknown as ValkeyClientLike;
  activeValkeyUrl = url;
  return valkeyClient;
}

async function waitForValkeyReady(client: ValkeyClientLike): Promise<boolean> {
  if (!client.status || client.status === 'ready' || !client.once) return true;
  return new Promise((resolve) => {
    const timer = setTimeout(() => done(false), STORE_TIMEOUT_MS);
    const onReady = () => done(true);
    const onError = () => done(false);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      client.off?.('ready', onReady);
      client.off?.('error', onError);
      resolve(ok);
    };
    client.once?.('ready', onReady);
    client.once?.('error', onError);
  });
}

function getRateLimiter(
  client: ValkeyClientLike,
  limit: number,
  windowMs: number
): RateLimiterRedis {
  const safeLimit = Math.max(1, Math.floor(limit));
  const durationSec = Math.max(1, Math.ceil(Math.max(1_000, windowMs) / 1_000));
  const cacheKey = `${safeLimit}:${durationSec}`;

  const existing = limiterCache.get(cacheKey);
  if (existing) return existing;

  if (limiterCache.size >= MAX_LIMITER_CACHE) {
    const oldestKey = limiterCache.keys().next().value;
    if (oldestKey !== undefined) limiterCache.delete(oldestKey);
  }

  const limiter = new RateLimiterRedis({
    storeClient: client as unknown as Redis,
    keyPrefix: 'rlflx',
    points: safeLimit,
    duration: durationSec,
  });
  limiterCache.set(cacheKey, limiter);
  return limiter;
}

async function upstashCommand(
  command: (string | number)[]
): Promise<unknown> {
  const config = getUpstashConfig();
  if (!config) return null;

  const response = await fetch(config.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(STORE_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error('Upstash Redis REST request failed.');
  }

  const data = (await response.json()) as {
    result?: unknown;
    error?: string;
  };
  if (data.error) {
    throw new Error('Upstash Redis REST command failed.');
  }

  return data.result ?? null;
}

/**
 * Atomic SET key value NX PX ttlMs.
 * Returns true if set, false if key already exists, or null when no store is
 * configured or the store request failed.
 */
export async function storeSetNxPx(
  key: string,
  value: string,
  ttlMs: number
): Promise<boolean | null> {
  const ttl = Math.max(1, Math.ceil(ttlMs));
  const client = getValkeyClient();

  if (client) {
    try {
      if (!(await waitForValkeyReady(client))) return null;
      const result = await client.set(key, value, 'PX', ttl, 'NX');
      return result === 'OK';
    } catch (error) {
      console.warn(
        '[STORE] Valkey SET NX PX failed:',
        error instanceof Error ? error.message : 'Unknown error'
      );
      return null;
    }
  }

  if (getUpstashConfig()) {
    try {
      const result = await upstashCommand(['SET', key, value, 'NX', 'PX', ttl]);
      return result === 'OK';
    } catch (error) {
      console.warn(
        '[STORE] Upstash SET NX PX failed:',
        error instanceof Error ? error.message : 'Unknown error'
      );
      return null;
    }
  }

  return null;
}

/**
 * Atomic GETDEL key.
 * Returns the deleted string value, or null when absent, unconfigured, or failed.
 */
export async function storeGetDel(key: string): Promise<string | null> {
  const client = getValkeyClient();

  if (client) {
    try {
      if (!(await waitForValkeyReady(client))) return null;
      const result = await client.getdel(key);
      return typeof result === 'string' ? result : null;
    } catch (error) {
      console.warn(
        '[STORE] Valkey GETDEL failed:',
        error instanceof Error ? error.message : 'Unknown error'
      );
      return null;
    }
  }

  if (getUpstashConfig()) {
    try {
      const result = await upstashCommand(['GETDEL', key]);
      return typeof result === 'string' ? result : null;
    } catch (error) {
      console.warn(
        '[STORE] Upstash GETDEL failed:',
        error instanceof Error ? error.message : 'Unknown error'
      );
      return null;
    }
  }

  return null;
}

/**
 * Distributed fixed-window rate limiter backed by Valkey (via rate-limiter-flexible)
 * or Upstash REST (via atomic Lua EVAL).
 * Returns null when no distributed store is configured or the store fails.
 */
export async function checkStoreRateLimit(
  key: string,
  limit: number,
  windowMs: number
): Promise<RateLimitResult | null> {
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeWindow = Math.max(1_000, Math.floor(windowMs));

  const client = getValkeyClient();
  if (client) {
    try {
      if (!(await waitForValkeyReady(client))) return null;
      const limiter = getRateLimiter(client, safeLimit, safeWindow);
      const res = await limiter.consume(key);
      return {
        allowed: true,
        remaining: Math.max(0, res.remainingPoints),
        resetMs: Math.max(1_000, res.msBeforeNext),
      };
    } catch (error) {
      if (
        error instanceof RateLimiterRes ||
        (error &&
          typeof error === 'object' &&
          !(error instanceof Error) &&
          'msBeforeNext' in error)
      ) {
        const res = error as { msBeforeNext: number };
        return {
          allowed: false,
          remaining: 0,
          resetMs: Math.max(1_000, Number(res.msBeforeNext) || safeWindow),
        };
      }
      console.warn(
        '[RATE_LIMIT] Valkey limiter unavailable:',
        error instanceof Error ? error.message : 'Unknown error'
      );
      return null;
    }
  }

  if (getUpstashConfig()) {
    const script = `
    local current = redis.call('INCR', KEYS[1])
    if current == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
    local ttl = redis.call('PTTL', KEYS[1])
    return { current, ttl }
  `;

    try {
      const raw = await upstashCommand([
        'EVAL',
        script,
        '1',
        key,
        String(safeWindow),
      ]);
      const result = Array.isArray(raw) ? raw : [];
      const count = Number(result[0]);
      const ttl = Number(result[1]);
      if (!Number.isFinite(count) || !Number.isFinite(ttl)) return null;
      return {
        allowed: count <= safeLimit,
        remaining: Math.max(0, safeLimit - count),
        resetMs: Math.max(1_000, ttl),
      };
    } catch (error) {
      console.warn(
        '[RATE_LIMIT] Distributed limiter unavailable:',
        error instanceof Error ? error.message : 'Unknown error'
      );
      return null;
    }
  }

  return null;
}

export function hasCapStandaloneConfig(): boolean {
  const url = process.env.CAP_STANDALONE_URL?.trim();
  const secret = process.env.CAP_SITE_SECRET?.trim();
  return Boolean(url && secret);
}

/**
 * Verifies a token against an optional self-hosted Cap Standalone instance.
 * Enforces HTTPS origin (unless CAP_STANDALONE_ALLOW_HTTP=true is explicitly set),
 * bounded 3s timeout, and fail-closed error handling.
 */
export async function verifyCapStandalone(
  token: string | undefined | null
): Promise<boolean> {
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
    return false;
  }

  const rawBaseUrl = process.env.CAP_STANDALONE_URL?.trim();
  const siteSecret = process.env.CAP_SITE_SECRET?.trim();
  const siteKey = process.env.CAP_SITE_KEY?.trim();

  if (!rawBaseUrl || !siteSecret) return false;

  let baseUrl: URL;
  try {
    baseUrl = new URL(rawBaseUrl);
  } catch {
    return false;
  }

  const allowHttp = process.env.CAP_STANDALONE_ALLOW_HTTP === 'true';
  if (
    (baseUrl.protocol !== 'https:' &&
      !(allowHttp && baseUrl.protocol === 'http:')) ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash
  ) {
    return false;
  }

  if (siteKey && !/^[A-Za-z0-9_-]{1,128}$/.test(siteKey)) {
    return false;
  }

  const normalizedPath = baseUrl.pathname.replace(/\/+$/, '');
  const verifyPath = siteKey
    ? `${normalizedPath}/${encodeURIComponent(siteKey)}/siteverify`
    : `${normalizedPath}/siteverify`;
  const verifyUrl = `${baseUrl.origin}${verifyPath}`;

  try {
    const response = await fetch(verifyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: siteSecret, response: token }),
      signal: AbortSignal.timeout(CAP_VERIFY_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const payload = (await response.json()) as { success?: unknown };
    return payload.success === true;
  } catch (error) {
    console.warn(
      '[CAPTCHA] Cap Standalone verification failed:',
      error instanceof Error ? error.message : 'Unknown error'
    );
    return false;
  }
}

export function setValkeyClientForTests(client: ValkeyClientLike | null): void {
  testClientOverride = client;
  limiterCache.clear();
}

export function resetStoreForTests(): void {
  if (valkeyClient) {
    try {
      valkeyClient.disconnect();
    } catch {}
    valkeyClient = null;
  }
  activeValkeyUrl = null;
  testClientOverride = null;
  limiterCache.clear();
}
