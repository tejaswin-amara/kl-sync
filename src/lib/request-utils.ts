import { NextRequest } from 'next/server';
import { isLocalE2ETestMode } from '@/lib/session';
import { checkStoreRateLimit, type RateLimitResult } from '@/lib/store';

export type { RateLimitResult };

let warnedUntrustedProxy = false;

/**
 * Resolve ERP authentication only from the server-set HttpOnly cookie.
 * Legacy header/body/query session transports are intentionally unsupported.
 */
export function resolveSessionToken(request: NextRequest): string | undefined {
  return request.cookies.get('kl_erp_session')?.value;
}

const MAX_RATE_LIMIT_KEYS = 10_000;
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function pruneRateLimitMap(now: number): void {
  if (rateLimitMap.size < MAX_RATE_LIMIT_KEYS) return;
  for (const [key, value] of rateLimitMap) {
    if (value.resetAt <= now) rateLimitMap.delete(key);
    if (rateLimitMap.size < MAX_RATE_LIMIT_KEYS) break;
  }
}

export function checkRateLimit(
  key: string,
  limit: number = 60,
  windowMs: number = 60_000
): RateLimitResult {
  const now = Date.now();
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeWindow = Math.max(1_000, Math.floor(windowMs));
  pruneRateLimitMap(now);

  const current = rateLimitMap.get(key);
  if (!current || current.resetAt <= now) {
    rateLimitMap.set(key, { count: 1, resetAt: now + safeWindow });
    return { allowed: true, remaining: safeLimit - 1, resetMs: safeWindow };
  }

  if (current.count >= safeLimit) {
    return {
      allowed: false,
      remaining: 0,
      resetMs: Math.max(0, current.resetAt - now),
    };
  }

  current.count += 1;
  return {
    allowed: true,
    remaining: safeLimit - current.count,
    resetMs: Math.max(0, current.resetAt - now),
  };
}

export async function checkRateLimitDistributed(
  key: string,
  limit: number = 60,
  windowMs: number = 60_000
): Promise<RateLimitResult> {
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeWindow = Math.max(1_000, Math.floor(windowMs));
  const distributed = await checkStoreRateLimit(key, safeLimit, safeWindow);
  if (distributed) return distributed;

  // In production, an unavailable Redis limiter must not silently downgrade
  // brute-force protection to per-instance memory on a serverless platform.
  if (process.env.NODE_ENV === 'production' && !isLocalE2ETestMode()) {
    return {
      allowed: false,
      remaining: 0,
      resetMs: safeWindow,
    };
  }

  return checkRateLimit(key, safeLimit, safeWindow);
}

export function getClientIP(request: NextRequest): string {
  // ponytail: auto-detect Vercel; upgrade to explicit allowlist if multi-provider needed
  const trustHeaders =
    process.env.TRUST_PROXY_HEADERS === 'true' ||
    process.env.VERCEL === '1';
  if (trustHeaders) {
    const xff = request.headers.get('x-forwarded-for');
    if (xff) return xff.split(',')[0].trim().slice(0, 128) || 'unknown';
    const realIp = request.headers.get('x-real-ip');
    if (realIp) return realIp.trim().slice(0, 128) || 'unknown';
  } else if (process.env.NODE_ENV === 'production' && !warnedUntrustedProxy) {
    warnedUntrustedProxy = true;
    console.warn(
      '[RATE_LIMIT] TRUST_PROXY_HEADERS is not enabled in self-hosted production; all clients share key "unknown".'
    );
  }

  return 'unknown';
}
