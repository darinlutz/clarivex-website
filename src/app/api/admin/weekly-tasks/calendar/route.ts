import { NextResponse } from 'next/server';
import { getCalendarWeek } from '@/lib/googleCalendar';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { dayOfWeekOf, isValidDate } from '@/lib/weeklyReport';

// The Admin page's Weekly Tasks preview: Google Calendar events for one week
// (src/lib/googleCalendar.ts). Admins only.
// GET ?weekStart=YYYY-MM-DD (a Monday): { configured, events, error }
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Log in to use this feature' }, { status: 401 });
  if (!isAdmin(user.role)) {
    return NextResponse.json({ error: 'This feature is not available for your account' }, { status: 403 });
  }
  const weekStart = new URL(request.url).searchParams.get('weekStart') ?? '';
  if (!isValidDate(weekStart) || dayOfWeekOf(weekStart) !== 1) {
    return NextResponse.json({ error: 'Pick the Monday the week starts on' }, { status: 400 });
  }
  return NextResponse.json(await getCalendarWeek(weekStart));
}
