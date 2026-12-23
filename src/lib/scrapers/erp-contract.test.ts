import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  getCaptcha,
  fetchAttendanceData,
  type CaptchaResponse,
} from './attendance';
import { fetchMarksData } from './marks';
import { fetchTimetableData } from './timetable';
import {
  parseGenericTable,
  checkRateLimitText,
  ERPRateLimitError,
  type ScraperSession,
} from './http-jar';
import { parseTimetable } from '../timetable-parser';
import {
  groupAttendanceRows,
  type GroupedSubjectAttendance,
} from '@/app/dashboard/attendance/page';

const CONTRACT_DIR = resolve(process.cwd(), 'tests', 'contracts', 'erp');

function loadFixture(name: string): string {
  return readFileSync(resolve(CONTRACT_DIR, name), 'utf8');
}

function loadSchema(name: string): JsonSchema {
  return JSON.parse(readFileSync(resolve(CONTRACT_DIR, name), 'utf8')) as JsonSchema;
}

interface JsonSchema {
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
  type?: string;
  const?: unknown;
  enum?: unknown[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  minItems?: number;
  uniqueItems?: boolean;
  required?: string[];
  additionalProperties?: boolean;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
}

function resolveRef(root: JsonSchema, ref: string): JsonSchema {
  const prefix = '#/$defs/';
  assert.ok(ref.startsWith(prefix), `Unsupported $ref: ${ref}`);
  const defName = ref.slice(prefix.length);
  const def = root.$defs?.[defName];
  assert.ok(def, `Missing schema definition for ${ref}`);
  return def;
}

/**
 * Lightweight Draft 2020-12 subset validator (zero new dependencies).
 */
function validateAgainstSchema(
  value: unknown,
  schema: JsonSchema,
  root: JsonSchema = schema,
  path = '$'
): string[] {
  const errors: string[] = [];

  if (schema.$ref) {
    return validateAgainstSchema(value, resolveRef(root, schema.$ref), root, path);
  }

  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
    return errors;
  }

  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
    return errors;
  }

  if (schema.type) {
    const typeOk =
      (schema.type === 'object' &&
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value)) ||
      (schema.type === 'array' && Array.isArray(value)) ||
      (schema.type === 'string' && typeof value === 'string') ||
      (schema.type === 'number' && typeof value === 'number' && Number.isFinite(value)) ||
      (schema.type === 'integer' && typeof value === 'number' && Number.isInteger(value)) ||
      (schema.type === 'boolean' && typeof value === 'boolean');
    if (!typeOk) {
      errors.push(`${path}: expected type ${schema.type}, got ${typeof value}`);
      return errors;
    }
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${path}: string length ${value.length} < minLength ${schema.minLength}`);
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${path}: "${value}" does not match pattern ${schema.pattern}`);
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: array length ${value.length} < minItems ${schema.minItems}`);
    }
    if (schema.uniqueItems) {
      const seen = new Set(value.map((item) => JSON.stringify(item)));
      if (seen.size !== value.length) {
        errors.push(`${path}: array items must be unique`);
      }
    }
    if (schema.items) {
      value.forEach((item, idx) => {
        errors.push(...validateAgainstSchema(item, schema.items!, root, `${path}[${idx}]`));
      });
    }
  }

  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (schema.required) {
      for (const reqKey of schema.required) {
        if (!(reqKey in record) || record[reqKey] === undefined) {
          errors.push(`${path}.${reqKey}: required property missing`);
        }
      }
    }
    if (schema.properties) {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (key in record && record[key] !== undefined) {
          errors.push(...validateAgainstSchema(record[key], propSchema, root, `${path}.${key}`));
        }
      }
    }
    if (schema.additionalProperties === false && schema.properties) {
      for (const key of Object.keys(record)) {
        if (!(key in schema.properties)) {
          errors.push(`${path}.${key}: unexpected additional property`);
        }
      }
    }
  }

  return errors;
}

const COMPONENT_CODE_MAP: Record<string, string> = {
  Lecture: 'L',
  Practical: 'P',
  Skilling: 'S',
  Tutorial: 'T',
  VAC: 'V',
  Audit: 'A',
  Aggregate: 'AGG',
};

const TIMETABLE_COMPONENT_MAP: Record<string, string> = {
  Lecture: 'L',
  Practical: 'P',
  Skill: 'S',
  Tutorial: 'T',
  VAC: 'V',
  Audit: 'A',
};

function attendanceStatus(pct: number): 'SAFE' | 'WARNING' | 'CRITICAL' {
  if (pct < 75) return 'CRITICAL';
  if (pct < 85) return 'WARNING';
  return 'SAFE';
}

function normalizeGroupedAttendance(grouped: GroupedSubjectAttendance[]) {
  return {
    contractVersion: '1.0',
    source: 'newerp.kluniversity.in',
    courses: grouped.map((course) => ({
      courseCode: course.subjectCode,
      courseTitle: course.subjectTitle,
      totalAttended: course.totalAttended,
      totalConducted: course.totalConducted,
      overallPercentage: course.overallPercentage,
      status: attendanceStatus(course.overallPercentage),
      components: course.components.map((comp) => ({
        name: comp.name,
        code: COMPONENT_CODE_MAP[comp.name] ?? 'AGG',
        weight: comp.weight,
        attended: comp.attended,
        conducted: comp.conducted,
        percentage: comp.percentage,
        status: attendanceStatus(comp.percentage),
      })),
    })),
  };
}

function normalizeParsedTimetable(parsed: ReturnType<typeof parseTimetable>) {
  const periodsPresent = parsed.timeSlotsPresent
    .map((slot) => parseInt(slot, 10))
    .filter((num) => Number.isInteger(num))
    .sort((a, b) => a - b);

  const days = parsed.daysPresent.map((day) => {
    const dayGrid = parsed.matrixGrid[day] || {};
    const slots = periodsPresent.flatMap((period) => {
      const entries = dayGrid[String(period)] || [];
      return entries.map((entry) => {
        const isLunch = period === 6 && entry.courseCode === 'LUNCH BREAK';
        const compCode = entry.component
          ? TIMETABLE_COMPONENT_MAP[entry.component]
          : undefined;
        return {
          period,
          isLunch,
          courseCode: entry.courseCode,
          ...(compCode ? { component: compCode } : {}),
          ...(entry.section ? { section: entry.section } : {}),
          room: entry.room,
          raw: entry.rawText,
        };
      });
    });
    return { day, slots };
  });

  return {
    contractVersion: '1.0',
    source: 'newerp.kluniversity.in',
    layout: parsed.layout,
    lunchPeriod: 6,
    periodsPresent,
    days,
  };
}

const dummySession: ScraperSession = {
  cookies: [{ name: 'PHPSESSID', value: 'synthetic_session_0001' }],
  csrfToken: 'SYNTHETIC_CSRF_TOKEN_0000000001',
};

describe('Shared ERP v1 Contract Parity (kl-sync)', () => {
  it('validates attendance-ltps.html against attendance.v1.schema.json with exact LTPS grouping', () => {
    const html = loadFixture('attendance-ltps.html');
    const schema = loadSchema('attendance.v1.schema.json');

    const rawRows = parseGenericTable(html);
    assert.equal(rawRows.length, 6);

    const grouped = groupAttendanceRows(rawRows);
    assert.equal(grouped.length, 3);

    const normalized = normalizeGroupedAttendance(grouped);
    const errors = validateAgainstSchema(normalized, schema);
    assert.deepEqual(errors, []);

    const byCode = new Map(normalized.courses.map((c) => [c.courseCode, c]));

    const c1 = byCode.get('25CS1001E');
    assert.ok(c1);
    assert.equal(c1.courseTitle, 'ALGORITHMS AND COMPLEXITY');
    assert.equal(c1.totalAttended, 34);
    assert.equal(c1.totalConducted, 38);
    assert.equal(c1.overallPercentage, 88.57);
    assert.equal(c1.status, 'SAFE');
    assert.deepEqual(
      c1.components.map((comp) => comp.code),
      ['L', 'P', 'S']
    );

    const c2 = byCode.get('25CS1002E');
    assert.ok(c2);
    assert.equal(c2.totalAttended, 22);
    assert.equal(c2.totalConducted, 28);
    assert.equal(c2.overallPercentage, 79);
    assert.equal(c2.status, 'WARNING');
    assert.deepEqual(
      c2.components.map((comp) => comp.code),
      ['L', 'T']
    );

    const c3 = byCode.get('25CS1003E');
    assert.ok(c3);
    assert.equal(c3.totalAttended, 14);
    assert.equal(c3.totalConducted, 20);
    assert.equal(c3.overallPercentage, 70);
    assert.equal(c3.status, 'CRITICAL');
    assert.deepEqual(
      c3.components.map((comp) => comp.code),
      ['L']
    );
  });

  it('validates timetable-t05.html against timetable.v1.schema.json with Period 6 lunch invariant', () => {
    const html = loadFixture('timetable-t05.html');
    const schema = loadSchema('timetable.v1.schema.json');

    const rawRows = parseGenericTable(html);
    assert.equal(rawRows.length, 2);

    const parsed = parseTimetable(rawRows);
    const normalized = normalizeParsedTimetable(parsed);
    const errors = validateAgainstSchema(normalized, schema);
    assert.deepEqual(errors, []);

    assert.equal(normalized.layout, 'matrix_days_rows');
    assert.equal(normalized.lunchPeriod, 6);
    assert.deepEqual(normalized.periodsPresent, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);

    const monday = normalized.days.find((d) => d.day === 'Monday');
    assert.ok(monday);
    assert.deepEqual(
      monday.slots.find((s) => s.period === 1),
      {
        period: 1,
        isLunch: false,
        courseCode: '25CS1001E',
        component: 'L',
        section: 'S-10',
        room: 'B101',
        raw: '25CS1001E-L - S-10 -RoomNo-B101',
      }
    );
    assert.equal(monday.slots.find((s) => s.period === 6)?.isLunch, true);
    assert.equal(monday.slots.find((s) => s.period === 6)?.courseCode, 'LUNCH BREAK');
    assert.equal(monday.slots.find((s) => s.period === 7)?.component, 'V');
    assert.equal(monday.slots.find((s) => s.period === 8)?.component, 'A');
    assert.equal(monday.slots.find((s) => s.period === 13)?.component, 'T');

    const tuesday = normalized.days.find((d) => d.day === 'Tuesday');
    assert.ok(tuesday);
    assert.equal(tuesday.slots.find((s) => s.period === 6)?.isLunch, true);
    assert.equal(tuesday.slots.find((s) => s.period === 6)?.courseCode, 'LUNCH BREAK');
  });

  it('preserves Period 6 LUNCH BREAK even when column 6 is omitted from raw HTML', () => {
    const html = `
      <table>
        <thead><tr><th>Day</th><th>1</th><th>2</th></tr></thead>
        <tbody><tr><td>Wednesday</td><td>25CS1001E-L - S-10 -RoomNo-B101</td><td>-</td></tr></tbody>
      </table>
    `;
    const parsed = parseTimetable(parseGenericTable(html));
    const normalized = normalizeParsedTimetable(parsed);
    const errors = validateAgainstSchema(normalized, loadSchema('timetable.v1.schema.json'));
    assert.deepEqual(errors, []);
    assert.ok(normalized.periodsPresent.includes(6));
    const wedLunch = normalized.days[0].slots.find((s) => s.period === 6);
    assert.equal(wedLunch?.isLunch, true);
    assert.equal(wedLunch?.courseCode, 'LUNCH BREAK');
  });

  it('extracts all synthetic rows from marks.html', async () => {
    const html = loadFixture('marks.html');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;

    try {
      const res = await fetchMarksData(dummySession, dummySession.csrfToken, '2026-2027', '2');
      assert.equal(res.success, true);
      assert.equal(res.data.length, 4);
      assert.deepEqual(res.data[0], {
        'Course Code': '25CS1001E',
        'Course Title': 'Algorithms And Complexity',
        Component: 'In-Sem-1',
        'Max Marks': '30',
        'Secured Marks': '24.5',
      });
      assert.equal(res.data[3]['Course Code'], '25CS1003E');
      assert.equal(res.data[3]['Secured Marks'], '19.5');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('extracts CSRF token, cookies, and captcha image from login.html', async () => {
    const html = loadFixture('login.html');
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('site%2Flogin')) {
        return new Response(html, {
          status: 200,
          headers: {
            'Content-Type': 'text/html',
            'Set-Cookie': 'PHPSESSID=synthetic_login_cookie_01; Path=/; HttpOnly',
          },
        });
      }
      return new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }) as typeof fetch;

    try {
      const result: CaptchaResponse = await getCaptcha();
      assert.equal(result.session.csrfToken, 'SYNTHETIC_CSRF_TOKEN_0000000001');
      assert.ok(result.captchaImage.startsWith('data:image/png;base64,'));
      assert.ok(
        result.session.cookies.some(
          (cookie) =>
            cookie.name === 'PHPSESSID' && cookie.value === 'synthetic_login_cookie_01'
        )
      );
      assert.ok(requestedUrls.some((url) => url.includes('site%2Fcaptcha')));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('detects session expiry on session-expired.html across attendance, marks, and timetable scrapers', async () => {
    const html = loadFixture('session-expired.html');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;

    try {
      await assert.rejects(
        () => fetchAttendanceData(dummySession, dummySession.csrfToken, '2026-2027', '2'),
        /Session expired/i
      );
      await assert.rejects(
        () => fetchMarksData(dummySession, dummySession.csrfToken, '2026-2027', '2'),
        /Session expired/i
      );
      await assert.rejects(
        () => fetchTimetableData(dummySession, dummySession.csrfToken, '2026-2027', '2'),
        /Session expired/i
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('detects ERP rate limiting on rate-limited.html', async () => {
    const html = loadFixture('rate-limited.html');
    assert.throws(
      () => checkRateLimitText(html),
      (err: unknown) => err instanceof ERPRateLimitError && err.retryAfter === 60
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;

    try {
      await assert.rejects(
        () => fetchAttendanceData(dummySession, dummySession.csrfToken, '2026-2027', '2'),
        (err: unknown) => err instanceof ERPRateLimitError
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects non-conforming payloads in the lightweight schema validator', () => {
    const attendanceSchema = loadSchema('attendance.v1.schema.json');
    const badErrors = validateAgainstSchema(
      {
        contractVersion: '1.0',
        source: 'newerp.kluniversity.in',
        courses: [
          {
            courseCode: 'BAD',
            courseTitle: '',
            totalAttended: -1,
            totalConducted: 10,
            overallPercentage: 120,
            status: 'UNKNOWN',
            components: [],
          },
        ],
      },
      attendanceSchema
    );
    assert.ok(badErrors.length >= 5);
  });
});
