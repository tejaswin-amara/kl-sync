import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  verifyCaptchaToken,
  consumeNonce,
  getCapSecret,
  registerCaptchaSession,
  consumeCaptchaSession,
} from './captcha';

const env = process.env as Record<string, string | undefined>;

function createSignedToken(
  overrides: Partial<{
    scope: unknown;
    exp: unknown;
    iat: unknown;
    rnd: unknown;
  }> = {}
): string {
  const secret = getCapSecret();
  const now = Date.now();
  const payload = {
    scope: 'login',
    exp: now + 60_000,
    iat: now,
    rnd: crypto.randomBytes(16).toString('hex'),
    ...overrides,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url'
  );
  const signature = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return `signed:${encoded}.${signature}`;
}

test('getCapSecret returns a usable server secret', () => {
  const secret = getCapSecret();
  assert.equal(typeof secret, 'string');
  assert.ok(secret.length >= 16);
});

test('verifyCaptchaToken rejects missing, malformed, and legacy tokens', async () => {
  assert.equal(await verifyCaptchaToken(null), false);
  assert.equal(await verifyCaptchaToken(undefined), false);
  assert.equal(await verifyCaptchaToken(''), false);
  assert.equal(await verifyCaptchaToken('not-a-token'), false);
  assert.equal(await verifyCaptchaToken('challenge-id:legacy-secret'), false);
  assert.equal(await verifyCaptchaToken('signed:broken'), false);
});

test('verifyCaptchaToken enforces login scope, expiry, issued-at, and nonce claims', async () => {
  assert.equal(await verifyCaptchaToken(createSignedToken()), true);

  assert.equal(
    await verifyCaptchaToken(createSignedToken({ scope: 'signup' })),
    false
  );
  assert.equal(
    await verifyCaptchaToken(createSignedToken({ exp: Date.now() - 1000 })),
    false
  );
  assert.equal(
    await verifyCaptchaToken(createSignedToken({ exp: undefined })),
    false
  );
  assert.equal(
    await verifyCaptchaToken(
      createSignedToken({ iat: Date.now() + 5 * 60_000 })
    ),
    false
  );
  assert.equal(
    await verifyCaptchaToken(createSignedToken({ rnd: 'short' })),
    false
  );
});

test('verifyCaptchaToken burns a valid signed token after its first use', async () => {
  const token = createSignedToken();
  assert.equal(await verifyCaptchaToken(token), true);
  assert.equal(await verifyCaptchaToken(token), false);
});

test('verifyCaptchaToken rejects tampered signatures and expired signed tokens', async () => {
  const token = createSignedToken();
  const [prefix, encoded, signature] = token.split(/[:.]/);
  assert.equal(prefix, 'signed');
  const tamperedSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
  assert.equal(
    await verifyCaptchaToken(`signed:${encoded}.${tamperedSignature}`),
    false
  );

  const expired = createSignedToken({
    exp: Date.now() - 1000,
    iat: Date.now() - 10_000,
  });
  assert.equal(await verifyCaptchaToken(expired), false);
});

test('consumeNonce enforces single-use nonce consumption in development', async () => {
  const signature = `nonce-${crypto.randomBytes(12).toString('hex')}`;
  assert.equal(await consumeNonce(signature, 10_000), true);
  assert.equal(await consumeNonce(signature, 10_000), false);
  assert.equal(await consumeNonce('invalid-ttl', 0), false);
});

test('image sessions, CapJS nonces, and signed tokens use atomic Redis replay controls', async () => {
  const previousUrl = env.UPSTASH_REDIS_REST_URL;
  const previousToken = env.UPSTASH_REDIS_REST_TOKEN;
  const previousFetch = globalThis.fetch;
  const commands: (string | number)[][] = [];
  const redis = new Map<string, string>();

  env.UPSTASH_REDIS_REST_URL = 'https://redis.example.test';
  env.UPSTASH_REDIS_REST_TOKEN = 'test-token';

  globalThis.fetch = async (_input, init) => {
    const command = JSON.parse(String(init?.body)) as (string | number)[];
    commands.push(command);
    const name = String(command[0]);
    const key = String(command[1]);

    if (name === 'SET') {
      if (redis.has(key)) {
        return new Response(JSON.stringify({ result: null }), { status: 200 });
      }
      redis.set(key, String(command[2]));
      return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
    }

    if (name === 'GETDEL') {
      const value = redis.get(key) ?? null;
      redis.delete(key);
      return new Response(JSON.stringify({ result: value }), { status: 200 });
    }

    return new Response(JSON.stringify({ error: 'Unexpected command' }), {
      status: 400,
    });
  };

  try {
    const session = `enc.${crypto.randomBytes(24).toString('base64url')}`;
    assert.equal(await registerCaptchaSession(session, 20_000), true);
    assert.equal(await consumeCaptchaSession(session), true);
    assert.equal(await consumeCaptchaSession(session), false);

    const nonce = `redis-nonce-${crypto.randomBytes(12).toString('hex')}`;
    assert.equal(await consumeNonce(nonce, 20_000), true);
    assert.equal(await consumeNonce(nonce, 20_000), false);

    const signedToken = createSignedToken();
    assert.equal(await verifyCaptchaToken(signedToken), true);
    assert.equal(await verifyCaptchaToken(signedToken), false);

    const setCommands = commands.filter((command) => command[0] === 'SET');
    const getdelCommands = commands.filter((command) => command[0] === 'GETDEL');
    assert.equal(setCommands.length, 5);
    assert.equal(getdelCommands.length, 2);
    for (const command of setCommands) {
      assert.ok(command.includes('NX'));
      assert.ok(command.includes('PX'));
    }
    assert.match(String(setCommands[0][1]), /^cap-session:/);
    assert.match(String(setCommands[1][1]), /^cap-nonce:/);
    assert.match(String(setCommands[2][1]), /^cap-nonce:/);
    assert.match(String(setCommands[3][1]), /^cap-consumed:/);
    assert.match(String(setCommands[4][1]), /^cap-consumed:/);
    for (const command of getdelCommands) {
      assert.match(String(command[1]), /^cap-session:/);
    }
  } finally {
    globalThis.fetch = previousFetch;
    if (previousUrl === undefined) delete env.UPSTASH_REDIS_REST_URL;
    else env.UPSTASH_REDIS_REST_URL = previousUrl;
    if (previousToken === undefined) delete env.UPSTASH_REDIS_REST_TOKEN;
    else env.UPSTASH_REDIS_REST_TOKEN = previousToken;
  }
});

test('local image challenge sessions expire and can be consumed only once', async () => {
  const session = `dev-session-${crypto.randomBytes(12).toString('hex')}`;
  assert.equal(await registerCaptchaSession(session, 10_000), true);
  assert.equal(await consumeCaptchaSession(session), true);
  assert.equal(await consumeCaptchaSession(session), false);

  const expiredSession = `expired-session-${crypto.randomBytes(12).toString('hex')}`;
  assert.equal(await registerCaptchaSession(expiredSession, 1), true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(await consumeCaptchaSession(expiredSession), false);
});

test('production CAPTCHA replay protection fails closed without distributed storage', async () => {
  const previousNodeEnv = env.NODE_ENV;
  const previousUrl = env.UPSTASH_REDIS_REST_URL;
  const previousToken = env.UPSTASH_REDIS_REST_TOKEN;

  env.NODE_ENV = 'production';
  delete env.UPSTASH_REDIS_REST_URL;
  delete env.UPSTASH_REDIS_REST_TOKEN;

  try {
    assert.equal(
      await verifyCaptchaToken(createSignedToken()),
      false
    );
    const productionSession = `production-session-${crypto.randomBytes(8).toString('hex')}`;
    assert.equal(await registerCaptchaSession(productionSession, 10_000), false);
    assert.equal(await consumeCaptchaSession(productionSession), false);
    assert.equal(
      await consumeNonce(
        `production-nonce-${crypto.randomBytes(8).toString('hex')}`,
        10_000
      ),
      false
    );
  } finally {
    if (previousNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = previousNodeEnv;
    if (previousUrl === undefined) delete env.UPSTASH_REDIS_REST_URL;
    else env.UPSTASH_REDIS_REST_URL = previousUrl;
    if (previousToken === undefined) delete env.UPSTASH_REDIS_REST_TOKEN;
    else env.UPSTASH_REDIS_REST_TOKEN = previousToken;
  }
});

test('Vercel production fails closed even if KL_SYNC_E2E_TEST_MODE is set', async () => {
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
    assert.equal(
      await registerCaptchaSession(`vercel-prod-${crypto.randomBytes(6).toString('hex')}`, 10_000),
      false
    );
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

test('getCapSecret derives a domain-separated key from SESSION_SECRET when CAP_SECRET is unset', () => {
  const prevCap = env.CAP_SECRET;
  const prevSession = env.SESSION_SECRET;
  try {
    delete env.CAP_SECRET;
    env.SESSION_SECRET = 'shared-session-secret-key-at-least-32-chars!!';
    const derived = getCapSecret();
    assert.notEqual(derived, env.SESSION_SECRET);
    assert.equal(derived.length, 64);
    assert.equal(getCapSecret(), derived);
  } finally {
    if (prevCap === undefined) delete env.CAP_SECRET;
    else env.CAP_SECRET = prevCap;
    if (prevSession === undefined) delete env.SESSION_SECRET;
    else env.SESSION_SECRET = prevSession;
  }
});

test('verifyCaptchaToken delegates to Cap Standalone when configured and fails closed on error', async () => {
  const prevUrl = env.CAP_STANDALONE_URL;
  const prevKey = env.CAP_SITE_KEY;
  const prevSecret = env.CAP_SITE_SECRET;
  const prevFetch = globalThis.fetch;

  try {
    env.CAP_STANDALONE_URL = 'https://cap.example.test';
    env.CAP_SITE_KEY = 'sitekey1';
    env.CAP_SITE_SECRET = 'sitesecret1';

    globalThis.fetch = async (input) => {
      assert.equal(String(input), 'https://cap.example.test/sitekey1/siteverify');
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    };
    assert.equal(await verifyCaptchaToken('cap-standalone-token'), true);

    globalThis.fetch = async () => {
      throw new Error('timeout');
    };
    assert.equal(await verifyCaptchaToken('cap-standalone-token'), false);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevUrl === undefined) delete env.CAP_STANDALONE_URL;
    else env.CAP_STANDALONE_URL = prevUrl;
    if (prevKey === undefined) delete env.CAP_SITE_KEY;
    else env.CAP_SITE_KEY = prevKey;
    if (prevSecret === undefined) delete env.CAP_SITE_SECRET;
    else env.CAP_SITE_SECRET = prevSecret;
  }
});
