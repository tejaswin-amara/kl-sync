import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { proxy } from './proxy';

const env = process.env as Record<string, string | undefined>;

test('proxy enforces nonce-based CSP without Report-Only or prod unsafe-eval', () => {
  const prevNodeEnv = env.NODE_ENV;
  env.NODE_ENV = 'production';
  try {
    const req = new NextRequest('https://klhb.vercel.app/');
    const res = proxy(req);
    const csp = res.headers.get('content-security-policy');
    assert.ok(csp, 'Expected enforced Content-Security-Policy header');
    assert.equal(
      res.headers.get('content-security-policy-report-only'),
      null,
      'Must not emit Report-Only header'
    );
    assert.match(csp, /script-src[^;]*'nonce-[^']+'/);
    assert.match(csp, /script-src[^;]*'strict-dynamic'/);
    assert.ok(
      !csp.includes("'unsafe-eval'"),
      'Production CSP must not allow unsafe-eval'
    );
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(csp.includes("object-src 'none'"));
  } finally {
    if (prevNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = prevNodeEnv;
  }
});

test('proxy never emits wildcard CORS on API routes', () => {
  const req = new NextRequest('https://klhb.vercel.app/api/captcha');
  const res = proxy(req);
  assert.notEqual(res.headers.get('access-control-allow-origin'), '*');
  assert.ok(res.headers.get('content-security-policy'));
});

test('proxy keeps /dashboard redirect guard for missing or legacy session cookies', () => {
  const missing = proxy(new NextRequest('https://klhb.vercel.app/dashboard'));
  assert.equal(missing.status, 307);
  assert.equal(missing.headers.get('location'), 'https://klhb.vercel.app/');

  const legacy = proxy(
    new NextRequest('https://klhb.vercel.app/dashboard/attendance', {
      headers: { cookie: 'kl_erp_session=b64.legacy' },
    })
  );
  assert.equal(legacy.status, 307);

  const encrypted = proxy(
    new NextRequest('https://klhb.vercel.app/dashboard/attendance', {
      headers: { cookie: 'kl_erp_session=enc.validciphertext' },
    })
  );
  assert.notEqual(encrypted.status, 307);
  assert.ok(encrypted.headers.get('content-security-policy'));
});

test('proxy generates a distinct nonce per request', () => {
  const csp1 = proxy(new NextRequest('https://klhb.vercel.app/')).headers.get(
    'content-security-policy'
  );
  const csp2 = proxy(new NextRequest('https://klhb.vercel.app/')).headers.get(
    'content-security-policy'
  );
  const n1 = csp1?.match(/'nonce-([^']+)'/)?.[1];
  const n2 = csp2?.match(/'nonce-([^']+)'/)?.[1];
  assert.ok(n1 && n2);
  assert.notEqual(n1, n2);
});
