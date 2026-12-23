import test from 'node:test';
import assert from 'node:assert/strict';
import { GET } from './healthz/route';
import { resetStoreForTests } from '@/lib/store';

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

test('GET /api/healthz returns 200 ok in memory/test mode with Cache-Control: no-store', async () => {
  const restore = saveEnv([
    'NODE_ENV',
    'VALKEY_URL',
    'REDIS_URL',
    'UPSTASH_REDIS_REST_URL',
    'UPSTASH_REDIS_REST_TOKEN',
  ]);
  try {
    resetStoreForTests();
    delete env.VALKEY_URL;
    delete env.REDIS_URL;
    delete env.UPSTASH_REDIS_REST_URL;
    delete env.UPSTASH_REDIS_REST_TOKEN;
    env.NODE_ENV = 'test';

    const res = await GET();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const json = (await res.json()) as {
      status: string;
      store: string;
      uptimeSec: number;
    };
    assert.equal(json.status, 'ok');
    assert.equal(json.store, 'memory');
    assert.equal(typeof json.uptimeSec, 'number');
  } finally {
    resetStoreForTests();
    restore();
  }
});

test('GET /api/healthz returns 503 degraded when unconfigured in production', async () => {
  const restore = saveEnv([
    'NODE_ENV',
    'VERCEL',
    'VERCEL_ENV',
    'KL_SYNC_E2E_TEST_MODE',
    'VALKEY_URL',
    'REDIS_URL',
    'UPSTASH_REDIS_REST_URL',
    'UPSTASH_REDIS_REST_TOKEN',
  ]);
  try {
    resetStoreForTests();
    delete env.VALKEY_URL;
    delete env.REDIS_URL;
    delete env.UPSTASH_REDIS_REST_URL;
    delete env.UPSTASH_REDIS_REST_TOKEN;
    delete env.KL_SYNC_E2E_TEST_MODE;
    env.NODE_ENV = 'production';

    const res = await GET();
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const json = (await res.json()) as { status: string; store: string };
    assert.equal(json.status, 'degraded');
    assert.equal(json.store, 'unconfigured');
  } finally {
    resetStoreForTests();
    restore();
  }
});

test('GET /api/healthz returns 200 ok with valkey store in production when VALKEY_URL is set', async () => {
  const restore = saveEnv(['NODE_ENV', 'VALKEY_URL']);
  try {
    resetStoreForTests();
    env.NODE_ENV = 'production';
    env.VALKEY_URL = 'redis://valkey:6379';

    const res = await GET();
    assert.equal(res.status, 200);
    const json = (await res.json()) as { status: string; store: string };
    assert.equal(json.status, 'ok');
    assert.equal(json.store, 'valkey');
  } finally {
    resetStoreForTests();
    restore();
  }
});
