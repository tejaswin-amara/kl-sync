import {
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import {
  isDemoModeEnabled,
  isLocalE2ETestMode,
  isVercelProduction,
} from '@/lib/session';

let devCapSecret: string | null = null;

const CAPTCHA_CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_CLOCK_SKEW_MS = 60_000;
const memoryNonces = new Map<string, number>();
const consumedTokensMap = new Map<string, number>();
const issuedCaptchaSessions = new Map<string, number>();

function hasDistributedStore(): boolean {
  return Boolean(
    process.env.UPSTASH_REDIS_REST_URL &&
      process.env.UPSTASH_REDIS_REST_TOKEN
  );
}

function canUseLocalReplayStore(): boolean {
  return process.env.NODE_ENV !== 'production' || isLocalE2ETestMode();
}

export function getCapSecret(): string {
  const dedicated = process.env.CAP_SECRET;
  if (dedicated) {
    if (dedicated.length >= 16) return dedicated;
    return createHash('sha256').update(dedicated).digest('hex');
  }

  const fallback = process.env.SESSION_SECRET || process.env.NEXTAUTH_SECRET;
  if (fallback) {
    return Buffer.from(
      hkdfSync('sha256', fallback, Buffer.alloc(0), 'kl-sync:cap-hmac:v1', 32)
    ).toString('hex');
  }

  if (process.env.NODE_ENV === 'production' || isVercelProduction()) {
    throw new Error(
      '[SECURITY FATAL] CAP_SECRET or SESSION_SECRET is required in production.'
    );
  }
  if (!devCapSecret) {
    devCapSecret = randomBytes(32).toString('hex');
  }
  return devCapSecret;
}

function cleanExpired(): void {
  const now = Date.now();
  for (const [key, expiresAt] of memoryNonces) {
    if (expiresAt <= now) memoryNonces.delete(key);
  }
  for (const [key, expiresAt] of consumedTokensMap) {
    if (expiresAt <= now) consumedTokensMap.delete(key);
  }
  for (const [key, expiresAt] of issuedCaptchaSessions) {
    if (expiresAt <= now) issuedCaptchaSessions.delete(key);
  }
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

async function upstashCommand(
  command: (string | number)[]
): Promise<unknown> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(1500),
  });

  if (!response.ok) {
    throw new Error('Distributed CAPTCHA store request failed.');
  }

  const data = (await response.json()) as {
    result?: unknown;
    error?: string;
  };
  if (data.error) {
    throw new Error('Distributed CAPTCHA store command failed.');
  }

  return data.result ?? null;
}


/**
 * Registers one upstream ERP image challenge. The cookie's browser Max-Age is
 * not sufficient for replay defense: the server also tracks this encrypted
 * session and permits exactly one login attempt with it.
 */
export async function registerCaptchaSession(
  sessionId: string,
  ttlMs = CAPTCHA_CHALLENGE_TTL_MS
): Promise<boolean> {
  if (
    typeof sessionId !== 'string' ||
    sessionId.length < 1 ||
    sessionId.length > 4096 ||
    !Number.isFinite(ttlMs) ||
    ttlMs <= 0
  ) {
    return false;
  }

  const ttl = Math.min(CAPTCHA_CHALLENGE_TTL_MS, Math.max(1, Math.ceil(ttlMs)));
  const key = `cap-session:${sha256Hex(sessionId)}`;

  if (hasDistributedStore()) {
    try {
      const result = await upstashCommand([
        'SET',
        key,
        '1',
        'NX',
        'PX',
        ttl,
      ]);
      return result === 'OK';
    } catch {
      console.warn(
        '[CAPTCHA] Could not register the upstream image challenge; rejecting issuance.'
      );
      return false;
    }
  }

  // Per-instance memory is suitable only for tests/local development.
  if (!canUseLocalReplayStore()) return false;

  cleanExpired();
  if (issuedCaptchaSessions.has(key)) return false;
  issuedCaptchaSessions.set(key, Date.now() + ttl);
  return true;
}

/**
 * Atomically consumes the server-issued image challenge. Redis GETDEL ensures
 * concurrent requests cannot redeem the same encrypted ERP session twice.
 */
export async function consumeCaptchaSession(
  sessionId: string
): Promise<boolean> {
  if (
    typeof sessionId !== 'string' ||
    sessionId.length < 1 ||
    sessionId.length > 4096
  ) {
    return false;
  }

  const key = `cap-session:${sha256Hex(sessionId)}`;

  if (hasDistributedStore()) {
    try {
      const result = await upstashCommand(['GETDEL', key]);
      return result === '1';
    } catch {
      console.warn(
        '[CAPTCHA] Distributed image-challenge consumption failed; rejecting login.'
      );
      return false;
    }
  }

  if (!canUseLocalReplayStore()) return false;

  cleanExpired();
  const expiresAt = issuedCaptchaSessions.get(key);
  if (!expiresAt || expiresAt <= Date.now()) {
    issuedCaptchaSessions.delete(key);
    return false;
  }

  issuedCaptchaSessions.delete(key);
  return true;
}

/**
 * Atomically consumes the CapJS challenge signature.
 *
 * Redis SET NX PX is the distributed single-use primitive. The in-memory
 * fallback is deliberately development-only: production must fail closed
 * rather than accepting a replay on another serverless instance.
 */
export async function consumeNonce(
  signatureHex: string,
  ttlMs: number
): Promise<boolean> {
  if (
    typeof signatureHex !== 'string' ||
    signatureHex.length < 1 ||
    signatureHex.length > 256 ||
    !Number.isFinite(ttlMs) ||
    ttlMs <= 0
  ) {
    return false;
  }

  const ttl = Math.max(1, Math.ceil(ttlMs));
  const key = `cap-nonce:${sha256Hex(signatureHex)}`;

  if (hasDistributedStore()) {
    try {
      const result = await upstashCommand([
        'SET',
        key,
        '1',
        'NX',
        'PX',
        ttl,
      ]);
      return result === 'OK';
    } catch {
      console.warn(
        '[CAPTCHA] Distributed nonce consumption failed; rejecting challenge.'
      );
      return false;
    }
  }

  if (!canUseLocalReplayStore()) {
    return false;
  }

  cleanExpired();
  if (memoryNonces.has(key)) return false;
  memoryNonces.set(key, Date.now() + ttl);
  return true;
}

/**
 * Verifies a server-issued CapJS login token and burns it exactly once.
 * Tokens are short-lived, scope-bound, signed, and replay-protected.
 */
export async function verifyCaptchaToken(
  token: string | undefined | null
): Promise<boolean> {
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
    return false;
  }

  if (
    isDemoModeEnabled() &&
    (token === 'demo_token' || token === 'demo_csrf_token_123')
  ) {
    return true;
  }

  if (!token.startsWith('signed:')) return false;

  const tokenPart = token.slice('signed:'.length);
  const separator = tokenPart.indexOf('.');
  if (
    separator <= 0 ||
    separator !== tokenPart.lastIndexOf('.') ||
    separator === tokenPart.length - 1
  ) {
    return false;
  }

  const encodedPayload = tokenPart.slice(0, separator);
  const signature = tokenPart.slice(separator + 1);
  if (
    !/^[A-Za-z0-9_-]+$/.test(encodedPayload) ||
    !/^[A-Za-z0-9_-]{43}$/.test(signature)
  ) {
    return false;
  }

  try {
    const secret = getCapSecret();
    const expectedSignature = createHmac('sha256', secret)
      .update(encodedPayload)
      .digest();
    const receivedSignature = Buffer.from(signature, 'base64url');

    if (
      receivedSignature.length !== expectedSignature.length ||
      !timingSafeEqual(receivedSignature, expectedSignature)
    ) {
      return false;
    }

    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as {
      scope?: unknown;
      exp?: unknown;
      iat?: unknown;
      rnd?: unknown;
    };

    const now = Date.now();
    if (
      payload.scope !== 'login' ||
      !Number.isSafeInteger(payload.exp) ||
      !Number.isSafeInteger(payload.iat) ||
      typeof payload.exp !== 'number' ||
      typeof payload.iat !== 'number' ||
      typeof payload.rnd !== 'string' ||
      !/^[a-f0-9]{32}$/.test(payload.rnd) ||
      payload.iat > now + MAX_CLOCK_SKEW_MS ||
      payload.iat < now - CAPTCHA_CHALLENGE_TTL_MS - MAX_CLOCK_SKEW_MS ||
      payload.exp <= now ||
      payload.exp <= payload.iat ||
      payload.exp - payload.iat >
        CAPTCHA_CHALLENGE_TTL_MS + MAX_CLOCK_SKEW_MS
    ) {
      return false;
    }

    const ttlMs = payload.exp - now;
    const consumedKey = `cap-consumed:${sha256Hex(tokenPart)}`;

    if (hasDistributedStore()) {
      const result = await upstashCommand([
        'SET',
        consumedKey,
        '1',
        'NX',
        'PX',
        Math.max(1, ttlMs),
      ]);
      return result === 'OK';
    }

    // A local Map cannot guarantee single-use verification across production
    // instances. Do not silently downgrade to it in production.
    if (!canUseLocalReplayStore()) return false;

    cleanExpired();
    if (consumedTokensMap.has(consumedKey)) return false;
    consumedTokensMap.set(consumedKey, payload.exp);
    return true;
  } catch {
    // Verification and storage errors are intentionally fail-closed.
    return false;
  }
}
