import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { GET, POST } from './erp-proxy/[module]/route';

test('POST /api/erp-proxy/attendance fails when CSRF token is missing', async () => {
  const req = new NextRequest('http://localhost/api/erp-proxy/attendance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ academicYear: '2023-24', semesterId: 'EVEN' }),
  });

  const params = Promise.resolve({ module: 'attendance' });
  const res = await POST(req, { params });

  assert.strictEqual(res.status, 400);
  const json = await res.json();
  assert.strictEqual(json.success, false);
  assert.strictEqual(json.error, 'CSRF token missing');
});

test('POST /api/erp-proxy/attendance fails when academicYear or semesterId is missing', async () => {
  const req = new NextRequest('http://localhost/api/erp-proxy/attendance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ csrfToken: 'demo_csrf_token_123' }),
  });

  const params = Promise.resolve({ module: 'attendance' });
  const res = await POST(req, { params });

  assert.strictEqual(res.status, 400);
  const json = await res.json();
  assert.strictEqual(json.success, false);
  assert.strictEqual(json.error, 'Missing academicYear or semesterId');
});

test('GET /api/erp-proxy/unknown-module returns 404 Not Found', async () => {
  const req = new NextRequest('http://localhost/api/erp-proxy/unknown-module', {
    method: 'GET',
  });

  const params = Promise.resolve({ module: 'unknown-module' });
  const res = await GET(req, { params });

  assert.strictEqual(res.status, 404);
  const json = await res.json();
  assert.strictEqual(json.success, false);
  assert.ok(json.error.includes('Unknown module'));
});

test('POST /api/erp-proxy/attendance with demo session returns mock attendance payload', async () => {
  const req = new NextRequest('http://localhost/api/erp-proxy/attendance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      academicYear: '2023-24',
      semesterId: 'EVEN',
      csrfToken: 'demo_csrf_token_123',
    }),
  });

  const params = Promise.resolve({ module: 'attendance' });
  const res = await POST(req, { params });

  assert.strictEqual(res.status, 200);
  const json = await res.json();
  assert.strictEqual(json.success, true);
  assert.ok(Array.isArray(json.attendanceData));
  assert.ok(json.attendanceData.length > 0);
});

test('GET /api/erp-proxy/profile with demo session returns mock profile payload', async () => {
  const req = new NextRequest('http://localhost/api/erp-proxy/profile', {
    method: 'GET',
    headers: {
      cookie: 'kl_erp_session=enc.demo_session_data',
    },
  });

  const params = Promise.resolve({ module: 'profile' });
  const res = await GET(req, { params });

  assert.strictEqual(res.status, 200);
  const json = await res.json();
  assert.strictEqual(json.success, true);
  assert.ok(json.data);
  assert.strictEqual(json.data.name, 'Alex Student');
});

test('GET /api/erp-proxy/cgpa with demo session returns mock CGPA payload', async () => {
  const req = new NextRequest('http://localhost/api/erp-proxy/cgpa', {
    method: 'GET',
    headers: {
      cookie: 'kl_erp_session=enc.demo_session_data',
    },
  });

  const params = Promise.resolve({ module: 'cgpa' });
  const res = await GET(req, { params });

  assert.strictEqual(res.status, 200);
  const json = await res.json();
  assert.strictEqual(json.success, true);
  assert.ok(Array.isArray(json.data));
  assert.strictEqual(json.data[0].CGPA, '9.15');
});

test('GET /api/erp-proxy/hostel normalizes to hostels in demo mode', async () => {
  const req = new NextRequest('http://localhost/api/erp-proxy/hostel', {
    method: 'GET',
    headers: {
      cookie: 'kl_erp_session=enc.demo_session_data',
    },
  });

  const res = await GET(req, { params: Promise.resolve({ module: 'hostel' }) });
  assert.strictEqual(res.status, 200);
  const json = await res.json();
  assert.strictEqual(json.success, true);
  assert.ok(Array.isArray(json.data));
  assert.strictEqual(json.data[0]['Hostel Name'], 'Tulasi Block');
});

test('GET /api/erp-proxy serves all demo modules', async () => {
  const modules = [
    'timetable?academicYear=2025-2026&semesterId=1&csrfToken=demo_csrf',
    'marks?academicYear=2025-2026&semesterId=1&csrfToken=demo_csrf',
    'profile',
    'fee',
    'cgpa?academicYear=2025-2026&semesterId=1',
    'circulars',
    'hostels',
    'library',
    'exam-seating',
  ];

  for (const modQuery of modules) {
    const [mod, query] = modQuery.split('?');
    const req = new NextRequest(
      `http://localhost/api/erp-proxy/${mod}${query ? `?${query}` : ''}`
    );
    const res = await GET(req, { params: Promise.resolve({ module: mod }) });
    assert.strictEqual(res.status, 200, `Module ${mod} failed with ${res.status}`);
    const json = await res.json();
    assert.strictEqual(json.success, true, `Module ${mod} returned success: false`);
  }
});

test('POST /api/erp-proxy/attendance sanitizes 502 error details and hashes session throttle key', async () => {
  const { createHash } = await import('node:crypto');
  const { encodeSession } = await import('@/lib/session');
  const { resetStoreForTests, setValkeyClientForTests } = await import('@/lib/store');
  const originalFetch = globalThis.fetch;
  const throttleKeys: string[] = [];

  setValkeyClientForTests({
    async set(key: string) {
      throttleKeys.push(key);
      return 'OK';
    },
    async getdel() {
      return null;
    },
    defineCommand() {},
    async rlflxIncr() {
      return [1, 60_000];
    },
    disconnect() {},
    on() {
      return undefined;
    },
  } as unknown as Parameters<typeof setValkeyClientForTests>[0]);

  try {
    globalThis.fetch = async () => {
      throw new TypeError('fetch failed: ECONNREFUSED 103.159.204.14:443');
    };

    const realSession = await encodeSession({
      cookies: [{ name: 'PHPSESSID', value: 'real_active_session_sanitize_1' }],
      csrfToken: 'real_active_csrf_sanitize_1',
      userAgent: 'Mozilla/5.0',
    });

    const req = new NextRequest('http://localhost/api/erp-proxy/attendance', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: `kl_erp_session=${realSession}`,
      },
      body: JSON.stringify({ academicYear: '2025-2026', semesterId: '1' }),
    });

    const res = await POST(req, { params: Promise.resolve({ module: 'attendance' }) });
    assert.strictEqual(res.status, 502);
    const json = await res.json();
    assert.strictEqual(json.success, false);
    assert.strictEqual(json.error, 'ERP Bad Gateway');
    assert.equal(json.details.includes('ECONNREFUSED'), false);
    assert.equal(json.details.includes('103.159.204.14'), false);

    const expectedHash = createHash('sha256').update(realSession).digest('hex');
    assert.ok(throttleKeys.includes(`erp-throttle:${expectedHash}`));
    assert.equal(
      throttleKeys.some((k) => k.includes(realSession.slice(0, 32))),
      false
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetStoreForTests();
  }
});
