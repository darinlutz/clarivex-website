import { NextResponse } from 'next/server';
import { createPrintJob } from '@/lib/printJobs';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { dayOfWeekOf, isValidDate, renderWeekReport } from '@/lib/weeklyReport';
import { listWeeklyTasks } from '@/lib/weeklyTasks';

// The Admin page's Weekly Tasks Print button. Admins only.
// POST { weekStart: 'YYYY-MM-DD' (a Monday) }: renders that week, Monday to
// Sunday with one day per page, and queues it for the print agent on the
// owner's Mac (src/lib/printJobs.ts).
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
    const tasks = await listWeeklyTasks(user.id);
    const job = await createPrintJob(renderWeekReport(tasks, weekStart), user.id);
    return NextResponse.json({ job });
  } catch (error) {
    console.error('Weekly tasks print error:', error);
    return NextResponse.json({ error: 'Failed to send the week to the printer' }, { status: 500 });
  }
}
