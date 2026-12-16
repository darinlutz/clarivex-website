import { NextResponse } from 'next/server';
import { getCalendarWeek } from '@/lib/googleCalendar';
import { createPrintJob } from '@/lib/printJobs';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { dayOfWeekOf, isValidDate, renderWeekReport } from '@/lib/weeklyReport';
import { listWeeklyTasks } from '@/lib/weeklyTasks';

// The Admin page's Weekly Tasks Print button. Admins only.
// POST { weekStart: 'YYYY-MM-DD' (a Monday) }: renders that week, Monday to
// Sunday with one day per page, tasks and Google Calendar events together,
// and queues it for the print agent on the owner's Mac (src/lib/printJobs.ts).
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Log in to use this feature' }, { status: 401 });
  if (!isAdmin(user.role)) {
    return NextResponse.json({ error: 'This feature is not available for your account' }, { status: 403 });
  }
  try {
    const body = await request.json().catch(() => ({}));
    const weekStart = typeof body.weekStart === 'string' ? body.weekStart : '';
    if (!isValidDate(weekStart) || dayOfWeekOf(weekStart) !== 1) {
      return NextResponse.json({ error: 'Pick the Monday the week starts on' }, { status: 400 });
    }
    // If the calendar can't be read, the week still prints with just the
    // tasks, and calendarError tells the panel why
    const [tasks, calendar] = await Promise.all([listWeeklyTasks(user.id), getCalendarWeek(weekStart)]);
    const job = await createPrintJob(renderWeekReport(tasks, weekStart, calendar.events), user.id);
    return NextResponse.json({ job, calendarError: calendar.error });
  } catch (error) {
    console.error('Weekly tasks print error:', error);
    return NextResponse.json({ error: 'Failed to send the week to the printer' }, { status: 500 });
  }
}
