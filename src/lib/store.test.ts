import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkStoreRateLimit,
  getStoreMode,
  hasCapStandaloneConfig,
  hasDistributedStore,
  resetStoreForTests,
  setValkeyClientForTests,
  storeGetDel,
  storeSetNxPx,
  verifyCapStandalone,
  type ValkeyClientLike,
} from './store';

const env = process.env as Record<string, string | undefined>;

function saveEnv(keys: string[]): () => void {
  const prev = new Map<string, string | undefined>();
  for (const key of keys) prev.set(key, env[key]);
  return () => {
    for (const [key, value] of prev) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  };
}

function createFakeValkey(): ValkeyClientLike & {
  store: Map<string, string>;
  counts: Map<string, { count: number; expiresAt: number }>;
  defineCommand: (name: string) => void;
  rlflxIncr: (args: string[]) => Promise<[number, number]>;
  failNext: Error | null;
} {
  const store = new Map<string, string>();
  const counts = new Map<string, { count: number; expiresAt: number }>();
  const fake = {
    store,
    counts,
    failNext: null as Error | null,
    async set(key: string, value: string) {
      if (fake.failNext) {
        const err = fake.failNext;
        fake.failNext = null;
        throw err;
      }
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    async getdel(key: string) {
      if (fake.failNext) {
        const err = fake.failNext;
        fake.failNext = null;
        throw err;
      }
      const val = store.get(key) ?? null;
      store.delete(key);
      return val;
    },
    defineCommand() {},
    async rlflxIncr(args: string[]) {
      if (fake.failNext) {
        const err = fake.failNext;
        fake.failNext = null;
        throw err;
      }
      const [key, points, durationSec] = args;
      const now = Date.now();
      let entry = counts.get(key);
      if (!entry || entry.expiresAt <= now) {
        entry = { count: 0, expiresAt: now + Number(durationSec) * 1000 };
      }
      entry.count += Number(points);
      counts.set(key, entry);
      return [entry.count, Math.max(1, entry.expiresAt - now)] as [number, number];
    },
    disconnect() {},
    on() {
      return fake;
    },
  };
  return fake;
}

test('getStoreMode prioritizes explicit VALKEY_URL, then Upstash/KV REST, then REDIS_URL', () => {
  const restore = saveEnv([
    'NODE_ENV',
    'VERCEL',
    'VERCEL_ENV',
    'KL_SYNC_E2E_TEST_MODE',
    'VALKEY_URL',
    'REDIS_URL',
    'UPSTASH_REDIS_REST_URL',
    'UPSTASH_REDIS_REST_TOKEN',
    'KV_REST_API_URL',
    'KV_REST_API_TOKEN',
  ]);

  try {
    resetStoreForTests();
    delete env.VALKEY_URL;
    delete env.REDIS_URL;
    delete env.UPSTASH_REDIS_REST_URL;
    delete env.UPSTASH_REDIS_REST_TOKEN;
    delete env.KV_REST_API_URL;
    delete env.KV_REST_API_TOKEN;
    delete env.KL_SYNC_E2E_TEST_MODE;
    env.NODE_ENV = 'test';
    assert.equal(getStoreMode(), 'memory');
    assert.equal(hasDistributedStore(), false);

    env.NODE_ENV = 'production';
    assert.equal(getStoreMode(), 'unconfigured');
    assert.equal(hasDistributedStore(), false);

    env.UPSTASH_REDIS_REST_URL = 'https://upstash.example.test';
    env.UPSTASH_REDIS_REST_TOKEN = 'tok';
    assert.equal(getStoreMode(), 'upstash');
    assert.equal(hasDistributedStore(), true);

    // Explicit VALKEY_URL still wins over Upstash REST
    env.VALKEY_URL = 'redis://localhost:6379';
    assert.equal(getStoreMode(), 'valkey');

    // Vercel Marketplace KV_REST_API_* + REDIS_URL prefers stateless Upstash REST
    delete env.VALKEY_URL;
    delete env.UPSTASH_REDIS_REST_URL;
    delete env.UPSTASH_REDIS_REST_TOKEN;
    env.KV_REST_API_URL = 'https://kv.example.test';
    env.KV_REST_API_TOKEN = 'kv-tok';
    env.REDIS_URL = 'redis://localhost:6379';
    assert.equal(getStoreMode(), 'upstash');

    // REDIS_URL alone still falls back to valkey/ioredis
    delete env.KV_REST_API_URL;
    delete env.KV_REST_API_TOKEN;
    assert.equal(getStoreMode(), 'valkey');
  } finally {
    resetStoreForTests();
    restore();
  }
});

test('Valkey storeSetNxPx, storeGetDel, and checkStoreRateLimit work atomically and fail closed on errors', async () => {
  const fake = createFakeValkey();
  setValkeyClientForTests(fake);

  try {
    assert.equal(getStoreMode(), 'valkey');
    assert.equal(await storeSetNxPx('k1', 'v1', 5000), true);
    assert.equal(await storeSetNxPx('k1', 'v2', 5000), false);
    assert.equal(await storeGetDel('k1'), 'v1');
    assert.equal(await storeGetDel('k1'), null);

    // Rate limit via RateLimiterRedis
    const r1 = await checkStoreRateLimit('ip-1', 2, 10_000);
    assert.deepEqual({ allowed: r1?.allowed, remaining: r1?.remaining }, { allowed: true, remaining: 1 });
    const r2 = await checkStoreRateLimit('ip-1', 2, 10_000);
    assert.deepEqual({ allowed: r2?.allowed, remaining: r2?.remaining }, { allowed: true, remaining: 0 });
    const r3 = await checkStoreRateLimit('ip-1', 2, 10_000);
    assert.equal(r3?.allowed, false);
    assert.equal(r3?.remaining, 0);

    // Store errors return null so callers fail closed
    fake.failNext = new Error('connection reset');
    assert.equal(await storeSetNxPx('k2', 'v', 5000), null);
    fake.failNext = new Error('connection reset');
    assert.equal(await storeGetDel('k2'), null);
    fake.failNext = new Error('connection reset');
    assert.equal(await checkStoreRateLimit('ip-err', 2, 10_000), null);
  } finally {
    resetStoreForTests();
  }
});

test('Upstash fallback handles SET NX PX, GETDEL, and Lua EVAL rate limit', async () => {
  const restore = saveEnv([
    'VALKEY_URL',
    'REDIS_URL',
    'UPSTASH_REDIS_REST_URL',
    'UPSTASH_REDIS_REST_TOKEN',
  ]);
  const prevFetch = globalThis.fetch;
  const commands: (string | number)[][] = [];
  const kv = new Map<string, string>();
  let evalCount = 0;

  try {
    resetStoreForTests();
    delete env.VALKEY_URL;
    delete env.REDIS_URL;
    env.UPSTASH_REDIS_REST_URL = 'https://upstash.example.test';
    env.UPSTASH_REDIS_REST_TOKEN = 'test-token';

    globalThis.fetch = async (_input, init) => {
      const cmd = JSON.parse(String(init?.body)) as (string | number)[];
      commands.push(cmd);
      if (cmd[0] === 'SET') {
        const key = String(cmd[1]);
        if (kv.has(key)) return new Response(JSON.stringify({ result: null }));
        kv.set(key, String(cmd[2]));
        return new Response(JSON.stringify({ result: 'OK' }));
      }
      if (cmd[0] === 'GETDEL') {
        const key = String(cmd[1]);
        const value = kv.get(key) ?? null;
        kv.delete(key);
        return new Response(JSON.stringify({ result: value }));
      }
      if (cmd[0] === 'EVAL') {
        evalCount += 1;
        return new Response(JSON.stringify({ result: [evalCount, 9000] }));
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 400 });
    };

    assert.equal(await storeSetNxPx('u1', '1', 5000), true);
    assert.equal(await storeSetNxPx('u1', '1', 5000), false);
    assert.equal(await storeGetDel('u1'), '1');

    const rl1 = await checkStoreRateLimit('u-ip', 1, 10_000);
    assert.equal(rl1?.allowed, true);
    assert.equal(rl1?.remaining, 0);
    const rl2 = await checkStoreRateLimit('u-ip', 1, 10_000);
    assert.equal(rl2?.allowed, false);
    assert.equal(rl2?.remaining, 0);
    assert.equal(commands.some((c) => c[0] === 'EVAL'), true);
  } finally {
    globalThis.fetch = prevFetch;
    resetStoreForTests();
    restore();
  }
});

test('verifyCapStandalone enforces HTTPS, uses siteverify, and fails closed on errors', async () => {
  const restore = saveEnv([
    'CAP_STANDALONE_URL',
    'CAP_SITE_KEY',
    'CAP_SITE_SECRET',
    'CAP_STANDALONE_ALLOW_HTTP',
  ]);
  const prevFetch = globalThis.fetch;
  let calledUrl = '';
  let calledBody = '';

  try {
    delete env.CAP_STANDALONE_URL;
    delete env.CAP_SITE_KEY;
    delete env.CAP_SITE_SECRET;
    delete env.CAP_STANDALONE_ALLOW_HTTP;
    assert.equal(hasCapStandaloneConfig(), false);
    assert.equal(await verifyCapStandalone('tok'), false);

    // Reject http:// unless explicitly enabled
    env.CAP_STANDALONE_URL = 'http://cap.example.test';
    env.CAP_SITE_SECRET = 'sec-123';
    env.CAP_SITE_KEY = 'site1';
    assert.equal(hasCapStandaloneConfig(), true);
    assert.equal(await verifyCapStandalone('tok'), false);

    // Valid HTTPS siteverify
    env.CAP_STANDALONE_URL = 'https://cap.example.test';
    globalThis.fetch = async (input, init) => {
      calledUrl = String(input);
      calledBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    };
    assert.equal(await verifyCapStandalone('cap-tok-abc'), true);
    assert.equal(calledUrl, 'https://cap.example.test/site1/siteverify');
    assert.deepEqual(JSON.parse(calledBody), {
      secret: 'sec-123',
      response: 'cap-tok-abc',
    });

    // Reject non-success / network error (fail closed)
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false }), { status: 200 });
    assert.equal(await verifyCapStandalone('bad-tok'), false);

    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    assert.equal(await verifyCapStandalone('err-tok'), false);
  } finally {
    globalThis.fetch = prevFetch;
    restore();
  }
});
