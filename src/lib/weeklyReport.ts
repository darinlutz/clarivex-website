// The Admin page's Weekly Tasks: shared types and the printed report.
// Pure (no database or server imports), so the browser can use it too.

export type TaskRecurrence = 'daily' | 'weekly' | 'once';

export type WeeklyTask = {
  id: number;
  title: string;
  // 'HH:MM' (24-hour), or null for a task with no set time
  time: string | null;
  recurrence: TaskRecurrence;
  // 1 = Monday ... 7 = Sunday, for weekly tasks
  dayOfWeek: number | null;
  // 'YYYY-MM-DD', for one-time tasks
  date: string | null;
};

export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export const MAX_TASK_TITLE_LENGTH = 200;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// Dates are handled as calendar days in UTC so no time zone can shift them.
function parseDay(value: string): Date | null {
  if (!DATE_PATTERN.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

export function isValidDate(value: string): boolean {
  return parseDay(value) !== null;
}

export function isValidTime(value: string): boolean {
  return TIME_PATTERN.test(value);
}

// 1 = Monday ... 7 = Sunday
export function dayOfWeekOf(value: string): number {
  const day = parseDay(value);
  if (!day) throw new Error(`Invalid date: ${value}`);
  return ((day.getUTCDay() + 6) % 7) + 1;
}

export function addDays(value: string, days: number): string {
  const day = parseDay(value);
  if (!day) throw new Error(`Invalid date: ${value}`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

// The Monday on or before the given date
export function mondayOf(value: string): string {
  return addDays(value, 1 - dayOfWeekOf(value));
}

// '14:30' -> '2:30 PM'
export function formatTime(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  const suffix = hours < 12 ? 'AM' : 'PM';
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

export function formatLongDate(value: string): string {
  const day = parseDay(value);
  if (!day) return value;
  return day.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

// The tasks that fall on one date, timed ones first in time order, then the
// rest in the order they were added (tasks arrive sorted by id).
export function tasksForDate(tasks: WeeklyTask[], date: string): WeeklyTask[] {
  const dayOfWeek = dayOfWeekOf(date);
  const onDay = tasks.filter(
    (task) =>
      task.recurrence === 'daily' ||
      (task.recurrence === 'weekly' && task.dayOfWeek === dayOfWeek) ||
      (task.recurrence === 'once' && task.date === date)
  );
  const timed = onDay.filter((task) => task.time).sort((a, b) => a.time!.localeCompare(b.time!));
  return [...timed, ...onDay.filter((task) => !task.time)];
}

const PAGE_WIDTH = 64;
const TIME_COLUMN = 10;

// Wraps a title to fit beside the time column
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = '';
    }
    let rest = word;
    while (rest.length > width) {
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(rest.slice(0, width));
      rest = rest.slice(width);
    }
    line = line ? `${line} ${rest}` : rest;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

// One page of the report: the day's name and date at the top, then a
// checkbox line per task.
export function renderDayPage(tasks: WeeklyTask[], date: string): string {
  const name = DAY_NAMES[dayOfWeekOf(date) - 1].toUpperCase();
  const heading = `${name}  -  ${formatLongDate(date)}`;
  const lines = [heading, '='.repeat(Math.max(heading.length, 40)), ''];
  const dayTasks = tasksForDate(tasks, date);
  if (dayTasks.length === 0) {
    lines.push('No tasks scheduled.');
  }
  const titleWidth = PAGE_WIDTH - TIME_COLUMN - 4;
  for (const task of dayTasks) {
    const time = (task.time ? formatTime(task.time) : '').padEnd(TIME_COLUMN);
    wrap(task.title, titleWidth).forEach((part, index) => {
      lines.push(index === 0 ? `[ ] ${time}${part}` : `${' '.repeat(4 + TIME_COLUMN)}${part}`);
    });
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

// The whole week, Monday through Sunday, one day per page. Pages are
// separated by form feeds, which the printer treats as page breaks.
export function renderWeekReport(tasks: WeeklyTask[], monday: string): string {
  const pages = Array.from({ length: 7 }, (_, index) => renderDayPage(tasks, addDays(monday, index)));
  return pages.join('\n\f');
}
