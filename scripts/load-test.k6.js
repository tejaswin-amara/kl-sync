/* global __ENV */
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const MAX_VUS = Math.max(1, parseInt(__ENV.VUS || '500', 10) || 500);
const RAMP_INITIAL_VUS = Math.max(1, Math.round(MAX_VUS * 0.2));
const ACADEMIC_YEAR = __ENV.ACADEMIC_YEAR || '2026-2027';
const SEMESTER_ID = __ENV.SEMESTER_ID || '2';
const MEMORY_URL = __ENV.MEMORY_URL || '';
const MAX_HEAP_MB = parseFloat(__ENV.MAX_HEAP_MB || '0') || 0;

function resolveAuthCookieHeader() {
  if (__ENV.AUTH_COOKIE) {
    return __ENV.AUTH_COOKIE;
  }
  if (__ENV.SESSION_TOKEN) {
    return `kl_erp_session=${__ENV.SESSION_TOKEN}`;
  }
  return '';
}

const serverErrors = new Rate('server_errors');
const healthLatency = new Trend('healthz_duration_ms', true);
const captchaLatency = new Trend('captcha_duration_ms', true);
const challengeLatency = new Trend('captcha_challenge_duration_ms', true);
const attendanceLatency = new Trend('attendance_proxy_duration_ms', true);

export const options = {
  stages: [
    { duration: '30s', target: RAMP_INITIAL_VUS },
    { duration: '1m', target: MAX_VUS },
    { duration: '1m', target: MAX_VUS },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<500'],
    server_errors: ['rate==0'],
    healthz_duration_ms: ['p(95)<200'],
    captcha_challenge_duration_ms: ['p(95)<400'],
  },
};

function recordServerStatus(res) {
  serverErrors.add(res.status >= 500);
}

export default function runLoadTest() {
  const authCookie = resolveAuthCookieHeader();

  group('healthz', () => {
    const res = http.get(`${BASE_URL}/api/healthz`, {
      tags: { endpoint: 'healthz' },
    });
    healthLatency.add(res.timings.duration);
    recordServerStatus(res);
    check(res, {
      'healthz status is 200': (r) => r.status === 200,
      'healthz reports ok': (r) => {
        try {
          return r.json('status') === 'ok';
        } catch {
          return false;
        }
      },
    });
  });

  group('captcha_challenge', () => {
    const res = http.get(`${BASE_URL}/api/captcha/challenge`, {
      tags: { endpoint: 'captcha_challenge' },
    });
    challengeLatency.add(res.timings.duration);
    recordServerStatus(res);
    check(res, {
      'captcha challenge is 200 or 429': (r) => r.status === 200 || r.status === 429,
    });
  });

  group('captcha', () => {
    const res = http.get(`${BASE_URL}/api/captcha`, {
      tags: { endpoint: 'captcha' },
    });
    captchaLatency.add(res.timings.duration);
    recordServerStatus(res);
    check(res, {
      'captcha is 200, 429, or 503 when ERP unreachable': (r) =>
        r.status === 200 || r.status === 429 || r.status === 503,
    });
  });

  if (authCookie) {
    group('erp_proxy_attendance', () => {
      const payload = JSON.stringify({
        academicYear: ACADEMIC_YEAR,
        semesterId: SEMESTER_ID,
      });
      const res = http.post(`${BASE_URL}/api/erp-proxy/attendance`, payload, {
        headers: {
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        tags: { endpoint: 'erp_proxy_attendance' },
      });
      attendanceLatency.add(res.timings.duration);
      recordServerStatus(res);
      check(res, {
        'attendance proxy is 200, 401, or 429': (r) =>
          r.status === 200 || r.status === 401 || r.status === 429,
      });
    });
  }

  if (MEMORY_URL && MAX_HEAP_MB > 0) {
    group('memory_bound', () => {
      const res = http.get(MEMORY_URL, {
        tags: { endpoint: 'memory_bound' },
      });
      recordServerStatus(res);
      check(res, {
        'memory endpoint returned 200': (r) => r.status === 200,
        'heap usage within bound': (r) => {
          try {
            const body = r.json();
            const heapMB =
              typeof body?.heapUsedMB === 'number'
                ? body.heapUsedMB
                : typeof body?.memory?.heapUsed === 'number'
                  ? body.memory.heapUsed / (1024 * 1024)
                  : NaN;
            return Number.isFinite(heapMB) && heapMB <= MAX_HEAP_MB;
          } catch {
            return false;
          }
        },
      });
    });
  }

  sleep(0.5);
}
