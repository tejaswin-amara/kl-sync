import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import {
  checkRateLimit,
  checkRateLimitDistributed,
  getClientIP,
  resolveSessionToken,
} from './request-utils';

const env = process.env as Record<string, string | undefined>;

test('checkRateLimit allows requests up to limit and blocks excess', () => {
  const key = 'test-ip-123';
  const limit = 5;
  const windowMs = 10000;

  for (let i = 0; i < limit; i++) {
    const res = checkRateLimit(key, limit, windowMs);
    assert.strictEqual(res.allowed, true, `Request ${i + 1} should be allowed`);
    assert.strictEqual(res.remaining, limit - 1 - i);
  }

  const blockedRes = checkRateLimit(key, limit, windowMs);
  assert.strictEqual(
    blockedRes.allowed,
    false,
    'Request exceeding limit should be blocked'
  );
  assert.strictEqual(blockedRes.remaining, 0);
});


test('resolveSessionToken accepts only the HttpOnly ERP session cookie', () => {
  const token = 'enc.valid-session-token';

  const cookieRequest = new NextRequest('http://localhost/api/example', {
    headers: { cookie: `kl_erp_session=${token}` },
  });
  assert.equal(resolveSessionToken(cookieRequest), token);

  const legacyHeaders: Array<Record<string, string>> = [
    { 'x-session-id': token },
    { authorization: `Bearer ${token}` },
  ];
  for (const headers of legacyHeaders) {
    const request = new NextRequest('http://localhost/api/example', {
      headers,
    });
    assert.equal(resolveSessionToken(request), undefined);
  }
});

test('production distributed rate limiting fails closed when Redis is unconfigured', async () => {
  const previousNodeEnv = env.NODE_ENV;
  const previousUrl = env.UPSTASH_REDIS_REST_URL;
  const previousToken = env.UPSTASH_REDIS_REST_TOKEN;

  env.NODE_ENV = 'production';
  delete env.UPSTASH_REDIS_REST_URL;
  delete env.UPSTASH_REDIS_REST_TOKEN;

  try {
    const result = await checkRateLimitDistributed(
      `production-missing-redis-${Date.now()}`,
      5,
      10_000
    );
    assert.equal(result.allowed, false);
    assert.equal(result.remaining, 0);
    assert.equal(result.resetMs, 10_000);
  } finally {
    if (previousNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = previousNodeEnv;
    if (previousUrl === undefined) delete env.UPSTASH_REDIS_REST_URL;
    else env.UPSTASH_REDIS_REST_URL = previousUrl;
    if (previousToken === undefined) delete env.UPSTASH_REDIS_REST_TOKEN;
    else env.UPSTASH_REDIS_REST_TOKEN = previousToken;
  }
});

test('Vercel production rate limiting fails closed even if KL_SYNC_E2E_TEST_MODE is true', async () => {
  const prevVercelEnv = env.VERCEL_ENV;
  const prevNodeEnv = env.NODE_ENV;
  const prevE2E = env.KL_SYNC_E2E_TEST_MODE;
  const prevUrl = env.UPSTASH_REDIS_REST_URL;
  const prevToken = env.UPSTASH_REDIS_REST_TOKEN;
  try {
    env.VERCEL_ENV = 'production';
    env.NODE_ENV = 'production';
    env.KL_SYNC_E2E_TEST_MODE = 'true';
    delete env.UPSTASH_REDIS_REST_URL;
    delete env.UPSTASH_REDIS_REST_TOKEN;
    const result = await checkRateLimitDistributed(
      `vercel-prod-rl-${Date.now()}`,
      5,
      10_000
    );
    assert.equal(result.allowed, false);
    assert.equal(result.remaining, 0);
  } finally {
    if (prevVercelEnv === undefined) delete env.VERCEL_ENV;
    else env.VERCEL_ENV = prevVercelEnv;
    if (prevNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = prevNodeEnv;
    if (prevE2E === undefined) delete env.KL_SYNC_E2E_TEST_MODE;
    else env.KL_SYNC_E2E_TEST_MODE = prevE2E;
    if (prevUrl === undefined) delete env.UPSTASH_REDIS_REST_URL;
    else env.UPSTASH_REDIS_REST_URL = prevUrl;
    if (prevToken === undefined) delete env.UPSTASH_REDIS_REST_TOKEN;
    else env.UPSTASH_REDIS_REST_TOKEN = prevToken;
  }
});

test('checkRateLimitDistributed delegates to shared Valkey store', async () => {
  const { resetStoreForTests, setValkeyClientForTests } = await import('./store');
  const counts = new Map<string, number>();
  setValkeyClientForTests({
    async set() {
      return 'OK';
    },
    async getdel() {
      return null;
    },
    defineCommand() {},
    async rlflxIncr(args: string[]) {
      const [key] = args;
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return [next, 10_000];
    },
    disconnect() {},
    on() {
      return undefined;
    },
  } as unknown as Parameters<typeof setValkeyClientForTests>[0]);

  try {
    const first = await checkRateLimitDistributed('delegated-key', 1, 10_000);
    assert.equal(first.allowed, true);
    assert.equal(first.remaining, 0);
    const second = await checkRateLimitDistributed('delegated-key', 1, 10_000);
    assert.equal(second.allowed, false);
    assert.equal(second.remaining, 0);
  } finally {
    resetStoreForTests();
  }
});

test('getClientIP trusts forwarded headers only when explicitly configured', () => {
  const previousTrust = env.TRUST_PROXY_HEADERS;
  const previousVercel = env.VERCEL;
  try {
    delete env.TRUST_PROXY_HEADERS;
    delete env.VERCEL;

    const xffReq = new NextRequest('http://localhost/api/ai/chat', {
      headers: {
        'x-forwarded-for': '203.0.113.195, 70.41.3.18, 150.172.238.178',
      },
    });
    assert.equal(getClientIP(xffReq), 'unknown');

    env.TRUST_PROXY_HEADERS = 'true';
    assert.equal(getClientIP(xffReq), '203.0.113.195');

    const realIpReq = new NextRequest('http://localhost/api/ai/chat', {
      headers: { 'x-real-ip': '198.51.100.42' },
    });
    assert.equal(getClientIP(realIpReq), '198.51.100.42');

    assert.equal(getClientIP(new NextRequest('http://localhost/api/ai/chat')), 'unknown');
  } finally {
    if (previousTrust === undefined) delete env.TRUST_PROXY_HEADERS;
    else env.TRUST_PROXY_HEADERS = previousTrust;
    if (previousVercel === undefined) delete env.VERCEL;
    else env.VERCEL = previousVercel;
  }
});
