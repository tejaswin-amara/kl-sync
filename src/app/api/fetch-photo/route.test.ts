import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { GET } from './route';
import { encodeSession } from '@/lib/session';

async function createSessionToken() {
  return encodeSession({
    cookies: [{ name: 'PHPSESSID', value: 'photo-test-session' }],
    csrfToken: 'photo-test-csrf',
  });
}

function photoRequest(sessionToken: string) {
  return new NextRequest(
    'http://localhost/api/fetch-photo?path=%2Fuploads%2Favatar.jpg',
    { headers: { cookie: `kl_erp_session=${sessionToken}` } }
  );
}

test('fetch-photo does not follow an ERP redirect to a different origin', async () => {
  const sessionToken = await createSessionToken();
  const originalFetch = globalThis.fetch;
  const requests: Array<{
    url: string;
    redirect: RequestRedirect | undefined;
    cookie: string | null;
  }> = [];

  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    requests.push({
      url: String(input),
      redirect: init?.redirect,
      cookie: new Headers(init?.headers).get('cookie'),
    });
    return new Response(null, {
      status: 302,
      headers: { location: 'https://169.254.169.254/latest/meta-data/' },
    });
  }) as typeof fetch;

  try {
    const response = await GET(photoRequest(sessionToken));

    assert.equal(response.status, 502);
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0]?.url,
      'https://newerp.kluniversity.in/uploads/avatar.jpg'
    );
    assert.equal(requests[0]?.redirect, 'manual');
    assert.match(requests[0]?.cookie ?? '', /PHPSESSID=photo-test-session/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetch-photo follows redirects only within the ERP origin', async () => {
  const sessionToken = await createSessionToken();
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];

  globalThis.fetch = (async (input: URL | RequestInfo) => {
    requestedUrls.push(String(input));
    if (requestedUrls.length === 1) {
      return new Response(null, {
        status: 302,
        headers: { location: '/uploads/canonical-avatar.jpg' },
      });
    }
    return new Response('image-bytes', {
      status: 200,
      headers: { 'Content-Type': 'image/jpeg' },
    });
  }) as typeof fetch;

  try {
    const response = await GET(photoRequest(sessionToken));

    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'image-bytes');
    assert.deepEqual(requestedUrls, [
      'https://newerp.kluniversity.in/uploads/avatar.jpg',
      'https://newerp.kluniversity.in/uploads/canonical-avatar.jpg',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetch-photo preserves ERP rate-limit responses', async () => {
  const sessionToken = await createSessionToken();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(null, {
      status: 429,
      headers: { 'Retry-After': '17' },
    })) as typeof fetch;

  try {
    const response = await GET(photoRequest(sessionToken));

    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '17');
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test('fetch-photo rejects session IDs supplied only in legacy headers', async () => {
  const sessionToken = await createSessionToken();
  const request = new NextRequest(
    'http://localhost/api/fetch-photo?path=%2Fuploads%2Favatar.jpg',
    { headers: { 'x-session-id': sessionToken } }
  );
  assert.equal((await GET(request)).status, 401);
});

test('fetch-photo rejects missing ID and path with 400', async () => {
  const response = await GET(new Request('http://localhost/api/fetch-photo'));
  assert.equal(response.status, 400);
  assert.equal(await response.text(), 'Missing ID or path');
});

test('fetch-photo rejects non-alphanumeric IDs and path traversal sequences', async () => {
  const maliciousIds = [
    '2100030000; rm -rf /',
    '../../etc/passwd',
    'student_id<script>',
    '2100030000%00',
    'http://attacker.com/photo.jpg',
  ];
  for (const id of maliciousIds) {
    const response = await GET(
      new Request(`http://localhost/api/fetch-photo?id=${encodeURIComponent(id)}`)
    );
    assert.equal(response.status, 400, `Expected 400 for malicious ID: ${id}`);
    assert.equal(await response.text(), 'Invalid ID format');
  }

  const maliciousPaths = [
    '../sensitive/file.txt',
    'uploads/..%2f..%2fetc/passwd',
    '%2e%2e/uploads/photo.jpg',
    'http://169.254.169.254/latest/meta-data',
    '//internal-erp-server/api/secret',
  ];
  for (const p of maliciousPaths) {
    const response = await GET(
      new Request(`http://localhost/api/fetch-photo?path=${encodeURIComponent(p)}`)
    );
    assert.equal(response.status, 400, `Expected 400 for malicious path: ${p}`);
    assert.equal(await response.text(), 'Invalid path');
  }
});

test('fetch-photo rejects paths outside /uploads/', async () => {
  const sessionToken = await createSessionToken();
  const nonUploadPaths = [
    '/api/admin/users',
    '/var/log/system.log',
    '/studentphotos/2100030000.jpg',
    '/config/database.json',
  ];
  for (const p of nonUploadPaths) {
    const request = new NextRequest(
      `http://localhost/api/fetch-photo?path=${encodeURIComponent(p)}`,
      { headers: { cookie: `kl_erp_session=${sessionToken}` } }
    );
    const response = await GET(request);
    assert.equal(response.status, 400, `Expected 400 for non-uploads path: ${p}`);
    assert.equal(await response.text(), 'Invalid photo path');
  }
});

test('fetch-photo returns demo placeholder SVG for demo session when demo mode is enabled', async () => {
  const { DEMO_SESSION } = await import('@/lib/fixtures');
  const demoToken = await encodeSession(DEMO_SESSION);
  const previousDemoMode = process.env.KL_SYNC_DEMO_MODE;
  process.env.KL_SYNC_DEMO_MODE = 'true';
  try {
    const request = new NextRequest(
      'http://localhost/api/fetch-photo?id=2100030000',
      { headers: { cookie: `kl_erp_session=${demoToken}` } }
    );
    const response = await GET(request);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/svg+xml');
    assert.ok((await response.text()).startsWith('<svg'));
  } finally {
    if (previousDemoMode === undefined) delete process.env.KL_SYNC_DEMO_MODE;
    else process.env.KL_SYNC_DEMO_MODE = previousDemoMode;
  }
});
