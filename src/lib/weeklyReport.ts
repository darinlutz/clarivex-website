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

// A Google Calendar event, already in the Weekly Tasks time zone
// (src/lib/googleCalendar.ts)
export type CalendarEvent = {
  id: string;
  title: string;
  // 'YYYY-MM-DD'; endDate is the last day the event touches (inclusive)
  startDate: string;
  endDate: string;
  // 'HH:MM' (24-hour); both null for an all-day event
  startTime: string | null;
  endTime: string | null;
};

// One line of a day: a task, or a calendar event
export type DayItem = {
  key: string;
  kind: 'task' | 'event';
  // At the top of the day with no time ('All day' events, and the later days of a multi-day event)
  allDay: boolean;
  time: string | null;
  title: string;
  note: string | null;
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

// 'Dec 25'
function formatShortDate(value: string): string {
  const day = parseDay(value);
  if (!day) return value;
  return day.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function eventItemForDate(event: CalendarEvent, date: string): DayItem {
  const base = { key: `event-${event.id}-${date}`, kind: 'event' as const, title: event.title };
  if (!event.startTime || !event.endTime) {
    return { ...base, allDay: true, time: null, note: null };
  }
  if (event.startDate === event.endDate) {
    const note = event.endTime !== event.startTime ? `until ${formatTime(event.endTime)}` : null;
    return { ...base, allDay: false, time: event.startTime, note };
  }
  // A timed event spanning several days: its start time on the first day,
  // then an all-day line on the following days
  if (date === event.startDate) {
    const note = `until ${formatShortDate(event.endDate)}, ${formatTime(event.endTime)}`;
    return { ...base, allDay: false, time: event.startTime, note };
  }
  if (date === event.endDate) {
    return { ...base, allDay: true, time: null, note: `until ${formatTime(event.endTime)}` };
  }
  return { ...base, allDay: true, time: null, note: 'continued' };
}

// Everything on one date: all-day events first, then tasks and events with a
// time in time order, then tasks with no time in the order they were added.
export function dayItems(tasks: WeeklyTask[], events: CalendarEvent[], date: string): DayItem[] {
  const eventItems = events
    .filter((event) => event.startDate <= date && date <= event.endDate)
    .map((event) => eventItemForDate(event, date));
  const taskItems: DayItem[] = tasksForDate(tasks, date).map((task) => ({
    key: `task-${task.id}`,
    kind: 'task',
    allDay: false,
    time: task.time,
    title: task.title,
    note: null,
  }));
  const timed = [...eventItems.filter((item) => !item.allDay), ...taskItems.filter((item) => item.time)];
  // Array.prototype.sort is stable, so events stay ahead of tasks at the same time
  timed.sort((a, b) => a.time!.localeCompare(b.time!));
  return [
    ...eventItems.filter((item) => item.allDay),
    ...timed,
    ...taskItems.filter((item) => !item.time),
  ];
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

// One page of the report: the day's name and date at the top, then a line
// per item. Tasks get a checkbox; calendar events get a bullet.
export function renderDayPage(tasks: WeeklyTask[], events: CalendarEvent[], date: string): string {
  const name = DAY_NAMES[dayOfWeekOf(date) - 1].toUpperCase();
  const heading = `${name}  -  ${formatLongDate(date)}`;
  const lines = [heading, '='.repeat(Math.max(heading.length, 40)), ''];
  const items = dayItems(tasks, events, date);
  if (items.length === 0) {
    lines.push('Nothing scheduled.');
  }
  const titleWidth = PAGE_WIDTH - TIME_COLUMN - 4;
  for (const item of items) {
    const marker = item.kind === 'task' ? '[ ] ' : ' *  ';
    const time = (item.allDay ? 'All day' : item.time ? formatTime(item.time) : '').padEnd(TIME_COLUMN);
    const text = item.note ? `${item.title} (${item.note})` : item.title;
    wrap(text, titleWidth).forEach((part, index) => {
      lines.push(index === 0 ? `${marker}${time}${part}` : `${' '.repeat(4 + TIME_COLUMN)}${part}`);
    });
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

// The whole week, Monday through Sunday, one day per page. Pages are
// separated by form feeds, which the printer treats as page breaks.
export function renderWeekReport(tasks: WeeklyTask[], monday: string, events: CalendarEvent[] = []): string {
  const pages = Array.from({ length: 7 }, (_, index) => renderDayPage(tasks, events, addDays(monday, index)));
  return pages.join('\n\f');
}
