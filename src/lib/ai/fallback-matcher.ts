import { isDemoModeEnabled, isDemoSession } from '@/lib/session';
import { ToolExecutionContext, ToolExecutionResult, executeTool } from './executor';

export interface FallbackMatchResult {
  text: string;
  toolCalls: Array<{
    tool: string;
    args: Record<string, unknown>;
    result: Record<string, unknown>;
  }>;
}

type ToolRunner = (
  toolName: string,
  args: unknown,
  context?: ToolExecutionContext
) => Promise<ToolExecutionResult>;

function isDemoContext(context?: ToolExecutionContext): boolean {
  if (context?.isDemo === true) return true;
  if (context?.isDemo === false) return false;
  return (
    isDemoModeEnabled() &&
    (!context?.session || isDemoSession(context.session))
  );
}

function extractSubject(q: string): string | undefined {
  if (q.includes('os') || q.includes('operating system')) return 'OS';
  if (q.includes('dsa') || q.includes('data structure')) return '23CS2101R';
  if (q.includes('dbms') || q.includes('database')) return '23CS2103R';
  if (q.includes('coa') || q.includes('architecture')) return '23CS2102R';
  return undefined;
}

function parseTargetPercent(query: string): number {
  const match = query.match(/\b(\d{1,3}(?:\.\d+)?)\s*%/);
  if (!match) return 75;
  const parsed = Number(match[1]);
  if (!Number.isFinite(parsed)) return 75;
  return Math.min(100, Math.max(1, parsed));
}

function unavailableText(label: string): string {
  return `Unable to retrieve your ${label} right now because live ERP data is unavailable. Please try again later.`;
}

function prefixDemo(text: string, demo: boolean): string {
  return demo ? `[Demo Mode] ${text}` : text;
}

function recordToolCall(
  toolCalls: FallbackMatchResult['toolCalls'],
  tool: string,
  args: Record<string, unknown>,
  res: ToolExecutionResult
): Record<string, unknown> {
  const resultObj =
    res.result && typeof res.result === 'object'
      ? (res.result as Record<string, unknown>)
      : {};
  toolCalls.push({
    tool,
    args,
    result: res.success
      ? { success: true, ...resultObj }
      : { success: false, error: res.error || 'Tool execution failed.' },
  });
  return resultObj;
}

export function formatToolResult(
  toolName: string,
  resultObj: Record<string, unknown>
): string | null {
  switch (toolName) {
    case 'getAttendance': {
      const res = resultObj as {
        attendance?: Array<Record<string, string>>;
        summary?: {
          totalSubjects: number;
          overallPercentage: number;
          atRiskCount: number;
        };
      };
      if (!res.attendance || res.attendance.length === 0) {
        return 'No attendance records found matching your query.';
      }
      const items = res.attendance
        .map(
          (item) =>
            `- **${item['Course Title'] || item['Course Code']}**: **${item['Attendance Percentage']}** (${item['Attended Hours']}/${item['Conducted Hours']} hrs)`
        )
        .join('\n');
      const summaryText = res.summary
        ? `\n\nOverall Attendance: **${res.summary.overallPercentage}%** across ${res.summary.totalSubjects} subjects.${res.summary.atRiskCount > 0 ? ` ⚠️ **${res.summary.atRiskCount} subject(s)** are below 75% target!` : ' ✅ All subjects are in good standing.'}`
        : '';
      return `Here is your attendance record:\n\n${items}${summaryText}`;
    }

    case 'getTimetable': {
      const res = resultObj as {
        schedule?: Array<{
          day: string;
          timeSlot: string;
          courseCode: string;
          courseTitle: string;
          room: string;
          faculty?: string;
        }>;
      };
      if (!res.schedule || res.schedule.length === 0) {
        return 'No classes scheduled for the selected day.';
      }
      const list = res.schedule
        .slice(0, 8)
        .map(
          (s) =>
            `- **${s.day} (${s.timeSlot})**: ${s.courseTitle || s.courseCode} @ ${s.room}${s.faculty ? ` (${s.faculty})` : ''}`
        )
        .join('\n');
      return `Here is your schedule:\n\n${list}`;
    }

    case 'getMarks': {
      const res = resultObj as { marks?: Array<Record<string, string>> };
      if (!res.marks || res.marks.length === 0) {
        return 'No internal evaluation marks records found.';
      }
      const list = res.marks
        .map(
          (m) =>
            `- **${m['Course Name'] || m['Course Code']}**: Internal 1: ${m['Internal 1'] || 'N/A'}, Internal 2: ${m['Internal 2'] || 'N/A'}, Assignment: ${m['Assignment'] || 'N/A'} (Total: **${m['Total Marks'] || 'N/A'}**)`
        )
        .join('\n');
      return `Here are your internal marks:\n\n${list}`;
    }

    case 'getFeeDetails': {
      const b = (resultObj as {
        breakdown?: {
          items: Array<{
            'Fee Type': string;
            Amount: string;
            'Paid Amount': string;
            'Balance Amount': string;
            Status: string;
          }>;
          totalPending: number;
          hasPendingDue: boolean;
        };
      }).breakdown;
      if (!b || !Array.isArray(b.items) || b.items.length === 0) {
        return 'Unable to retrieve fee breakdown right now.';
      }
      const items = b.items
        .map(
          (i) =>
            `- **${i['Fee Type']}**: Total ₹${i.Amount} | Paid ₹${i['Paid Amount']} | Pending **₹${i['Balance Amount']}** (${i.Status})`
        )
        .join('\n');
      const alert = b.hasPendingDue
        ? `\n\n⚠️ You have an outstanding fee balance of **₹${b.totalPending.toLocaleString('en-IN')}**.`
        : `\n\n✅ All fees are fully paid!`;
      return `Here is your fee breakdown:\n\n${items}${alert}`;
    }

    case 'getStudentProfile': {
      const p = (resultObj as {
        profile?: {
          name: string;
          universityId: string;
          program?: string;
          department?: string;
        };
      }).profile;
      if (!p) return null;
      return `**Student Profile**:\n- **Name**: ${p.name}\n- **ID**: ${p.universityId}\n- **Program**: ${p.program || 'N/A'}\n- **Department**: ${p.department || 'N/A'}`;
    }

    case 'calculateAttendanceTarget': {
      const msg = (resultObj as { message?: string }).message;
      return typeof msg === 'string' && msg.length > 0 ? msg : null;
    }

    case 'predictCGPA': {
      const res = resultObj as {
        currentCGPA?: number;
        predictedCGPA?: number;
        gpaDelta?: number;
        totalCredits?: number;
      };
      if (typeof res.predictedCGPA !== 'number') return null;
      const sign = (res.gpaDelta || 0) >= 0 ? '+' : '';
      return `🎯 **CGPA Forecast**:\n- Current CGPA: **${res.currentCGPA}**\n- Predicted CGPA: **${res.predictedCGPA}** (${sign}${res.gpaDelta})\n- Total Credits: **${res.totalCredits}**`;
    }

    default:
      return null;
  }
}

function sumAttendanceHours(resultObj: Record<string, unknown>): {
  attended: number;
  conducted: number;
} {
  const rows = (resultObj as { attendance?: Array<Record<string, unknown>> })
    .attendance;
  if (!Array.isArray(rows)) return { attended: 0, conducted: 0 };
  let attended = 0;
  let conducted = 0;
  for (const row of rows) {
    const a = parseFloat(String(row['Attended Hours'] || '0'));
    const c = parseFloat(String(row['Conducted Hours'] || '0'));
    if (Number.isFinite(a)) attended += a;
    if (Number.isFinite(c)) conducted += c;
  }
  return { attended, conducted };
}

export async function matchOfflineQuery(
  userQuery: string,
  context?: ToolExecutionContext,
  toolRunner: ToolRunner = executeTool
): Promise<FallbackMatchResult> {
  const q = userQuery.toLowerCase();
  const demo = isDemoContext(context);
  const toolCalls: FallbackMatchResult['toolCalls'] = [];

  // 1. Target calculation BEFORE generic attendance check
  if (
    q.includes('target') ||
    q.includes('classes needed') ||
    q.includes('need to attend') ||
    q.includes('how many classes') ||
    q.includes('calculate classes') ||
    q.includes('need for') ||
    q.includes('miss') ||
    q.includes('bunk')
  ) {
    const targetPercent = parseTargetPercent(userQuery);
    const subject = extractSubject(q);
    const attRes = await toolRunner(
      'getAttendance',
      subject ? { subject } : {},
      context
    );
    const attObj =
      attRes.result && typeof attRes.result === 'object'
        ? (attRes.result as Record<string, unknown>)
        : {};
    let { attended, conducted } = attRes.success
      ? sumAttendanceHours(attObj)
      : { attended: 0, conducted: 0 };

    if (conducted <= 0) {
      if (!demo) {
        return { text: unavailableText('attendance target calculation'), toolCalls };
      }
      attended = 33;
      conducted = 40;
    }

    const args = {
      currentAttended: attended,
      currentTotal: conducted,
      targetPercent,
    };
    const res = await toolRunner('calculateAttendanceTarget', args, context);
    const resultObj = recordToolCall(
      toolCalls,
      'calculateAttendanceTarget',
      args,
      res
    );
    const formatted = res.success
      ? formatToolResult('calculateAttendanceTarget', resultObj)
      : null;
    return {
      text: formatted
        ? prefixDemo(formatted, demo)
        : unavailableText('attendance target calculation'),
      toolCalls,
    };
  }

  // 2. Attendance check
  if (
    q.includes('attendance') ||
    q.includes('absent') ||
    q.includes('present')
  ) {
    const subject = extractSubject(q);
    const args = subject ? { subject } : {};
    const res = await toolRunner('getAttendance', args, context);
    const resultObj = recordToolCall(toolCalls, 'getAttendance', args, res);
    const formatted = res.success
      ? formatToolResult('getAttendance', resultObj)
      : null;
    return {
      text: formatted ? prefixDemo(formatted, demo) : unavailableText('attendance'),
      toolCalls,
    };
  }

  // 3. Timetable check
  if (
    q.includes('schedule') ||
    q.includes('timetable') ||
    q.includes('class') ||
    q.includes('today') ||
    q.includes('tomorrow')
  ) {
    const day = q.includes('tomorrow') ? 'Tomorrow' : 'Today';
    const res = await toolRunner('getTimetable', { day }, context);
    const resultObj = recordToolCall(toolCalls, 'getTimetable', { day }, res);
    const formatted = res.success
      ? formatToolResult('getTimetable', resultObj)
      : null;
    return {
      text: formatted ? prefixDemo(formatted, demo) : unavailableText('timetable'),
      toolCalls,
    };
  }

  // 4. CGPA prediction check
  if (
    q.includes('cgpa') ||
    q.includes('gpa') ||
    q.includes('predict') ||
    q.includes('roadmap')
  ) {
    if (!demo) {
      return {
        text: 'To predict your CGPA in offline mode, please provide your current CGPA, completed credits, and upcoming course credits with expected grades.',
        toolCalls,
      };
    }
    const demoArgs = {
      currentCGPA: 8.42,
      completedCredits: 72,
      newCourses: [
        { credits: 4, expectedGrade: 'O' },
        { credits: 3, expectedGrade: 'A+' },
      ],
    };
    const res = await toolRunner('predictCGPA', demoArgs, context);
    const resultObj = recordToolCall(toolCalls, 'predictCGPA', demoArgs, res);
    const formatted = res.success
      ? formatToolResult('predictCGPA', resultObj)
      : null;
    return {
      text: formatted
        ? prefixDemo(formatted, true)
        : unavailableText('CGPA forecast'),
      toolCalls,
    };
  }

  // 5. Marks check
  if (
    q.includes('mark') ||
    q.includes('score') ||
    q.includes('exam') ||
    q.includes('internal')
  ) {
    const res = await toolRunner('getMarks', {}, context);
    const resultObj = recordToolCall(toolCalls, 'getMarks', {}, res);
    const formatted = res.success ? formatToolResult('getMarks', resultObj) : null;
    return {
      text: formatted ? prefixDemo(formatted, demo) : unavailableText('marks'),
      toolCalls,
    };
  }

  // 6. Fee details check
  if (
    q.includes('fee') ||
    q.includes('due') ||
    q.includes('paid') ||
    q.includes('balance') ||
    q.includes('cost')
  ) {
    const res = await toolRunner('getFeeDetails', {}, context);
    const resultObj = recordToolCall(toolCalls, 'getFeeDetails', {}, res);
    const formatted = res.success
      ? formatToolResult('getFeeDetails', resultObj)
      : null;
    return {
      text: formatted
        ? prefixDemo(formatted, demo)
        : unavailableText('fee details'),
      toolCalls,
    };
  }

  // 7. Profile check
  if (
    q.includes('profile') ||
    q.includes('id') ||
    q.includes('name') ||
    q.includes('program')
  ) {
    const res = await toolRunner('getStudentProfile', {}, context);
    const resultObj = recordToolCall(toolCalls, 'getStudentProfile', {}, res);
    const formatted = res.success
      ? formatToolResult('getStudentProfile', resultObj)
      : null;
    return {
      text: formatted ? prefixDemo(formatted, demo) : unavailableText('profile'),
      toolCalls,
    };
  }

  return {
    text:
      `[Basic Offline Mode] I am KL Sync Copilot. Live AI is not configured so I am running in basic offline mode. You can ask me about:\n\n` +
      `- 🎯 **Attendance**: *"What is my attendance?"*\n` +
      `- 📅 **Timetable**: *"Show my classes today"* or *"What is my schedule tomorrow?"*\n` +
      `- 📝 **Marks**: *"Show internal exam marks"*\n` +
      `- 💳 **Fee Details**: *"Show fee balance"*\n` +
      `- 🎓 **CGPA**: *"Predict CGPA"*`,
    toolCalls: [],
  };
}
