import test from 'node:test';
import assert from 'node:assert/strict';
import { matchOfflineQuery } from './fallback-matcher';
import type { ToolExecutionContext, ToolExecutionResult } from './executor';

const LIVE_CONTEXT: ToolExecutionContext = {
  isDemo: false,
  academicYear: '2026-2027',
  semesterId: '2',
  session: {
    cookies: [{ name: 'PHPSESSID', value: 'live_sess_999' }],
    csrfToken: 'live_csrf_999',
  },
};

function makeRunner(
  responses: Record<string, ToolExecutionResult>
): (
  toolName: string,
  args: unknown,
  context?: ToolExecutionContext
) => Promise<ToolExecutionResult> {
  return async (toolName, args) => {
    const found = responses[toolName];
    if (found) return found;
    return {
      success: false,
      tool: toolName,
      args: (args as Record<string, unknown>) || {},
      error: `No stubbed result for ${toolName}`,
    };
  };
}

test('fallback-matcher formats real live attendance data and never fabricates demo values', async () => {
  const runner = makeRunner({
    getAttendance: {
      success: true,
      tool: 'getAttendance',
      args: {},
      result: {
        success: true,
        attendance: [
          {
            'Course Code': 'CS999',
            'Course Title': 'Distributed Systems',
            'Attended Hours': '16',
            'Conducted Hours': '26',
            'Attendance Percentage': '61.5%',
          },
        ],
        summary: {
          totalSubjects: 1,
          overallPercentage: 61.5,
          atRiskCount: 1,
        },
      },
    },
  });

  const res = await matchOfflineQuery(
    'What is my attendance?',
    LIVE_CONTEXT,
    runner
  );
  assert.ok(res.text.includes('61.5%'));
  assert.ok(res.text.includes('Distributed Systems'));
  assert.ok(res.text.includes('16/26'));
  assert.ok(!res.text.includes('82.5%'));
  assert.ok(!res.text.includes('33/40'));
});

test('fallback-matcher formats real live timetable, marks, fee, and profile records', async () => {
  const runner = makeRunner({
    getTimetable: {
      success: true,
      tool: 'getTimetable',
      args: { day: 'Today' },
      result: {
        success: true,
        schedule: [
          {
            day: 'Tuesday',
            timeSlot: '10:00 - 10:50',
            courseCode: 'CS999',
            courseTitle: 'Distributed Systems',
            room: 'Lab-402',
            faculty: 'Dr. Rao',
          },
        ],
      },
    },
    getMarks: {
      success: true,
      tool: 'getMarks',
      args: {},
      result: {
        success: true,
        marks: [
          {
            'Course Code': 'CS999',
            'Course Name': 'Distributed Systems',
            'Internal 1': '19/25',
            'Internal 2': '21/25',
            'Total Marks': '40/50',
          },
        ],
      },
    },
    getFeeDetails: {
      success: true,
      tool: 'getFeeDetails',
      args: {},
      result: {
        success: true,
        breakdown: {
          items: [
            {
              'Fee Type': 'Lab Fee',
              Amount: '15,000',
              'Paid Amount': '2,655',
              'Balance Amount': '12,345',
              Status: 'PENDING',
            },
          ],
          totalAmount: 15000,
          totalPaid: 2655,
          totalPending: 12345,
          hasPendingDue: true,
        },
      },
    },
    getStudentProfile: {
      success: true,
      tool: 'getStudentProfile',
      args: {},
      result: {
        success: true,
        profile: {
          name: 'Asha Verma',
          universityId: '2400099999',
          program: 'B.Tech CSE',
          department: 'CSIT',
        },
      },
    },
  });

  const tt = await matchOfflineQuery('Show timetable today', LIVE_CONTEXT, runner);
  assert.ok(tt.text.includes('Lab-402'));
  assert.ok(!tt.text.includes('C-301'));

  const marks = await matchOfflineQuery('Show my marks', LIVE_CONTEXT, runner);
  assert.ok(marks.text.includes('CS999') || marks.text.includes('Distributed Systems'));
  assert.ok(marks.text.includes('19/25'));
  assert.ok(!marks.text.includes('24/25'));

  const fees = await matchOfflineQuery('Show fee balance', LIVE_CONTEXT, runner);
  assert.ok(fees.text.includes('12,345'));
  assert.ok(!fees.text.includes('45,000'));

  const profile = await matchOfflineQuery('Show my profile', LIVE_CONTEXT, runner);
  assert.ok(profile.text.includes('Asha Verma'));
  assert.ok(profile.text.includes('2400099999'));
  assert.ok(!profile.text.includes('2100030000'));
  assert.ok(!profile.text.includes('Demo Student'));
});

test('fallback-matcher computes attendance target from live fetched attendance and requested percent', async () => {
  let capturedArgs: Record<string, unknown> | undefined;
  const runner = makeRunner({
    getAttendance: {
      success: true,
      tool: 'getAttendance',
      args: {},
      result: {
        success: true,
        attendance: [
          {
            'Course Code': 'CS999',
            'Course Title': 'Distributed Systems',
            'Attended Hours': '15',
            'Conducted Hours': '25',
            'Attendance Percentage': '60%',
          },
        ],
      },
    },
    calculateAttendanceTarget: {
      success: true,
      tool: 'calculateAttendanceTarget',
      args: {},
      result: {
        success: true,
        message: 'You need 15 more classes to reach 75%.',
      },
    },
  });

  const spyRunner: typeof runner = async (toolName, args, ctx) => {
    if (toolName === 'calculateAttendanceTarget') {
      capturedArgs = args as Record<string, unknown>;
    }
    return runner(toolName, args, ctx);
  };

  const res = await matchOfflineQuery(
    'How many classes do I need for 80% attendance?',
    LIVE_CONTEXT,
    spyRunner
  );
  assert.equal(capturedArgs?.currentAttended, 15);
  assert.equal(capturedArgs?.currentTotal, 25);
  assert.equal(capturedArgs?.targetPercent, 80);
  assert.ok(!res.text.includes('33/40'));
  assert.ok(!res.text.includes('82.5%'));
});

test('fallback-matcher returns honest unavailable message on failed or empty live tool results', async () => {
  const failingRunner = makeRunner({});
  const att = await matchOfflineQuery(
    'What is my attendance?',
    LIVE_CONTEXT,
    failingRunner
  );
  assert.ok(!att.text.includes('82.5%'));
  assert.ok(!att.text.includes('33/40'));
  assert.match(att.text.toLowerCase(), /unavailable|could not|unable/);

  const target = await matchOfflineQuery(
    'How many classes do I need for 75%?',
    LIVE_CONTEXT,
    failingRunner
  );
  assert.ok(!target.text.includes('3 more classes'));
  assert.match(target.text.toLowerCase(), /unavailable|could not|unable/);

  const cgpa = await matchOfflineQuery(
    'Predict my CGPA',
    LIVE_CONTEXT,
    failingRunner
  );
  assert.ok(!cgpa.text.includes('8.42'));
  assert.ok(!cgpa.text.includes('8.55'));
  assert.match(cgpa.text.toLowerCase(), /cgpa|credits|provide|unavailable/);

  const profile = await matchOfflineQuery(
    'Show my profile',
    LIVE_CONTEXT,
    failingRunner
  );
  assert.ok(!profile.text.includes('2100030000'));
  assert.ok(!profile.text.includes('Demo Student'));
  assert.match(profile.text.toLowerCase(), /unavailable|could not|unable/);
});
