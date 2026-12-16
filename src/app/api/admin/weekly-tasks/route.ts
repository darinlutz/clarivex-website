import { NextResponse } from 'next/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { isValidDate, isValidTime, MAX_TASK_TITLE_LENGTH, type WeeklyTask } from '@/lib/weeklyReport';
import {
  countWeeklyTasks,
  createWeeklyTask,
  deleteWeeklyTask,
  listWeeklyTasks,
  MAX_TASKS_PER_USER,
  updateWeeklyTask,
} from '@/lib/weeklyTasks';

// The Admin page's Weekly Tasks (src/lib/weeklyTasks.ts). Admins only; each
// Admin sees only their own tasks.
// GET: the tasks. POST: adds one. PATCH { id, ... }: changes one. DELETE { id }: removes one.
async function adminOrDenied() {
  const user = await getCurrentUser();
  if (!user) return { denied: NextResponse.json({ error: 'Log in to use this feature' }, { status: 401 }) };
  if (!isAdmin(user.role)) {
    return { denied: NextResponse.json({ error: 'This feature is not available for your account' }, { status: 403 }) };
  }
  return { user };
}

// Checks a task from the request body: { title, time?, recurrence, dayOfWeek?, date? }
function parseTask(body: Record<string, unknown>): { task: Omit<WeeklyTask, 'id'> } | { error: string } {
  const title = typeof body.title === 'string' ? body.title.trim().replace(/\s+/g, ' ') : '';
  if (!title) return { error: 'Enter the task' };
  if (title.length > MAX_TASK_TITLE_LENGTH) {
    return { error: `Keep the task under ${MAX_TASK_TITLE_LENGTH} characters` };
  }

  const rawTime = typeof body.time === 'string' ? body.time.trim() : '';
  if (rawTime && !isValidTime(rawTime)) return { error: 'Enter the time as HH:MM' };
  const time = rawTime || null;

  if (body.recurrence === 'daily') {
    return { task: { title, time, recurrence: 'daily', dayOfWeek: null, date: null } };
  }
  if (body.recurrence === 'weekly') {
    const dayOfWeek = Number(body.dayOfWeek);
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 1 || dayOfWeek > 7) return { error: 'Pick a day of the week' };
    return { task: { title, time, recurrence: 'weekly', dayOfWeek, date: null } };
  }
  if (body.recurrence === 'once') {
    const date = typeof body.date === 'string' ? body.date : '';
    if (!isValidDate(date)) return { error: 'Pick a date' };
    return { task: { title, time, recurrence: 'once', dayOfWeek: null, date } };
  }
  return { error: 'Choose how often the task happens' };
}

function parseId(body: Record<string, unknown>): number | null {
  const id = Number(body.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET() {
  const { denied, user } = await adminOrDenied();
  if (denied) return denied;
  try {
    return NextResponse.json({ tasks: await listWeeklyTasks(user.id) });
  } catch (error) {
    console.error('Weekly tasks read error:', error);
    return NextResponse.json({ error: 'Failed to read the tasks' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const { denied, user } = await adminOrDenied();
  if (denied) return denied;
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = parseTask(body);
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
    if ((await countWeeklyTasks(user.id)) >= MAX_TASKS_PER_USER) {
      return NextResponse.json({ error: `You can keep up to ${MAX_TASKS_PER_USER} tasks` }, { status: 400 });
    }
    return NextResponse.json({ task: await createWeeklyTask(user.id, parsed.task) });
  } catch (error) {
    console.error('Weekly task create error:', error);
    return NextResponse.json({ error: 'Failed to add the task' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const { denied, user } = await adminOrDenied();
  if (denied) return denied;
  try {
    const body = await request.json().catch(() => ({}));
    const id = parseId(body);
    if (!id) return NextResponse.json({ error: 'Missing task id' }, { status: 400 });
    const parsed = parseTask(body);
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const task = await updateWeeklyTask(user.id, id, parsed.task);
    if (!task) return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    return NextResponse.json({ task });
  } catch (error) {
    console.error('Weekly task update error:', error);
    return NextResponse.json({ error: 'Failed to save the task' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const { denied, user } = await adminOrDenied();
  if (denied) return denied;
  try {
    const body = await request.json().catch(() => ({}));
    const id = parseId(body);
    if (!id) return NextResponse.json({ error: 'Missing task id' }, { status: 400 });
    if (!(await deleteWeeklyTask(user.id, id))) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Weekly task delete error:', error);
    return NextResponse.json({ error: 'Failed to delete the task' }, { status: 500 });
  }
}
