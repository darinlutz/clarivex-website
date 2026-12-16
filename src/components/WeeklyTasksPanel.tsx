'use client';

import { useEffect, useState } from 'react';
import {
  addDays,
  DAY_NAMES,
  formatLongDate,
  formatTime,
  MAX_TASK_TITLE_LENGTH,
  mondayOf,
  dayItems,
  type CalendarEvent,
  type TaskRecurrence,
  type WeeklyTask,
} from '@/lib/weeklyReport';

// Event the Print at Home panel listens for, so a printed week shows up in
// its list of recent jobs right away
export const PRINT_JOB_QUEUED_EVENT = 'clarivex:print-job-queued';

type CalendarWeek = { weekStart: string; configured: boolean; events: CalendarEvent[]; error: string | null };
type Message = { kind: 'error' | 'warning' | 'success'; text: string };

const MESSAGE_STYLES: Record<Message['kind'], string> = {
  error: 'bg-red-100 border-red-300 text-red-700',
  warning: 'bg-amber-100 border-amber-300 text-amber-800',
  success: 'bg-green-100 border-green-300 text-green-700',
};

type Draft = { title: string; time: string; recurrence: TaskRecurrence; dayOfWeek: number; date: string };

function todayLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// The week to print by default: this week if today is Monday, otherwise next week
function defaultWeekStart(): string {
  const today = todayLocal();
  const monday = mondayOf(today);
  return monday === today ? monday : addDays(monday, 7);
}

const emptyDraft = (): Draft => ({ title: '', time: '', recurrence: 'daily', dayOfWeek: 1, date: todayLocal() });

function describeSchedule(task: WeeklyTask): string {
  if (task.recurrence === 'daily') return 'Every day';
  if (task.recurrence === 'weekly') return `Every ${DAY_NAMES[(task.dayOfWeek ?? 1) - 1]}`;
  return `Once, ${formatLongDate(task.date ?? '')}`;
}

const inputClass =
  'w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-dark-blue focus:outline-none focus:ring-2 focus:ring-powder-500';

// The Admin page's Weekly Tasks: every-day, weekly and one-time tasks with
// an optional time, printed a week at a time (Monday to Sunday, one day per
// page) through the home print agent (src/lib/weeklyTasks.ts).
export default function WeeklyTasksPanel({ initialTasks }: { initialTasks: WeeklyTask[] }) {
  const [tasks, setTasks] = useState(initialTasks);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [weekStart, setWeekStart] = useState(defaultWeekStart);
  const [printing, setPrinting] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [calendar, setCalendar] = useState<CalendarWeek | null>(null);

  // Google Calendar events for the week shown (src/lib/googleCalendar.ts)
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/admin/weekly-tasks/calendar?weekStart=${weekStart}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Failed to load calendar events');
        setCalendar({ weekStart, configured: data.configured, events: data.events ?? [], error: data.error ?? null });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        const text = err instanceof Error ? err.message : 'Failed to load calendar events';
        setCalendar({ weekStart, configured: true, events: [], error: text });
      });
    return () => controller.abort();
  }, [weekStart]);

  const calendarLoading = calendar?.weekStart !== weekStart;
  const events = calendarLoading ? [] : (calendar?.events ?? []);

  const update = (changes: Partial<Draft>) => setDraft((current) => ({ ...current, ...changes }));

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.title.trim()) return;
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch('/api/admin/weekly-tasks', {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, id: editingId ?? undefined }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Failed to save the task');
      setTasks((current) =>
        editingId ? current.map((task) => (task.id === editingId ? data.task : task)) : [...current, data.task]
      );
      // Keep the schedule so several tasks for the same day are quick to add
      setDraft((current) => ({ ...current, title: '', time: '' }));
      setEditingId(null);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to save the task' });
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (task: WeeklyTask) => {
    setEditingId(task.id);
    setMessage(null);
    setDraft({
      title: task.title,
      time: task.time ?? '',
      recurrence: task.recurrence,
      dayOfWeek: task.dayOfWeek ?? 1,
      date: task.date ?? todayLocal(),
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraft(emptyDraft());
  };

  const remove = async (task: WeeklyTask) => {
    if (!window.confirm(`Delete "${task.title}"?`)) return;
    setMessage(null);
    try {
      const response = await fetch('/api/admin/weekly-tasks', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: task.id }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Failed to delete the task');
      setTasks((current) => current.filter((item) => item.id !== task.id));
      if (editingId === task.id) cancelEdit();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to delete the task' });
    }
  };

  const print = async () => {
    setPrinting(true);
    setMessage(null);
    try {
      const response = await fetch('/api/admin/weekly-tasks/print', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ weekStart }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Failed to send the week to the printer');
      window.dispatchEvent(new CustomEvent(PRINT_JOB_QUEUED_EVENT, { detail: data.job }));
      const sent = `Week of ${formatLongDate(weekStart)} sent to the printer`;
      setMessage(
        data.calendarError
          ? { kind: 'warning', text: `${sent} without calendar events: ${data.calendarError}` }
          : { kind: 'success', text: `${sent}.` }
      );
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to send the week to the printer' });
    } finally {
      setPrinting(false);
    }
  };

  const groups: { label: string; items: WeeklyTask[] }[] = [
    { label: 'Every day', items: tasks.filter((task) => task.recurrence === 'daily') },
    {
      label: 'Every week',
      items: tasks
        .filter((task) => task.recurrence === 'weekly')
        .sort((a, b) => (a.dayOfWeek ?? 0) - (b.dayOfWeek ?? 0)),
    },
    {
      label: 'One time',
      items: tasks
        .filter((task) => task.recurrence === 'once')
        .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')),
    },
  ];

  const weekDates = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));

  return (
    <div className="rounded-xl border-2 border-slate-200 bg-slate-50 p-6 sm:p-8">
      <h2 className="text-2xl font-bold text-dark-blue">Weekly Tasks</h2>
      <p className="text-slate-600 mt-1 mb-4">
        Tasks for every day, for one day each week, or for one date, together with your Google Calendar events. Print
        sends a week to the home printer, Monday through Sunday, one day per page.
      </p>

      {/* Add / edit a task */}
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_9rem] gap-3">
          <div>
            <label htmlFor="weekly-task-title" className="block text-sm font-semibold text-slate-700 mb-1">
              Task
            </label>
            <input
              id="weekly-task-title"
              value={draft.title}
              onChange={(event) => update({ title: event.target.value })}
              maxLength={MAX_TASK_TITLE_LENGTH}
              placeholder="Take out trash"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="weekly-task-time" className="block text-sm font-semibold text-slate-700 mb-1">
              Time <span className="font-normal text-slate-500">(optional)</span>
            </label>
            <input
              id="weekly-task-time"
              type="time"
              value={draft.time}
              onChange={(event) => update({ time: event.target.value })}
              className={inputClass}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="weekly-task-recurrence" className="block text-sm font-semibold text-slate-700 mb-1">
              Repeats
            </label>
            <select
              id="weekly-task-recurrence"
              value={draft.recurrence}
              onChange={(event) => update({ recurrence: event.target.value as TaskRecurrence })}
              className={inputClass}
            >
              <option value="daily">Every day</option>
              <option value="weekly">Every week on...</option>
              <option value="once">One time on...</option>
            </select>
          </div>
          {draft.recurrence === 'weekly' && (
            <div>
              <label htmlFor="weekly-task-day" className="block text-sm font-semibold text-slate-700 mb-1">
                Day
              </label>
              <select
                id="weekly-task-day"
                value={draft.dayOfWeek}
                onChange={(event) => update({ dayOfWeek: Number(event.target.value) })}
                className={inputClass}
              >
                {DAY_NAMES.map((name, index) => (
                  <option key={name} value={index + 1}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {draft.recurrence === 'once' && (
            <div>
              <label htmlFor="weekly-task-date" className="block text-sm font-semibold text-slate-700 mb-1">
                Date
              </label>
              <input
                id="weekly-task-date"
                type="date"
                value={draft.date}
                onChange={(event) => update({ date: event.target.value })}
                className={inputClass}
              />
            </div>
          )}
        </div>

        <div className="flex gap-3">
          <button
            type="submit"
            disabled={saving || !draft.title.trim()}
            className="flex-1 px-6 py-2.5 rounded-lg font-bold text-white bg-gradient-to-r from-powder-500 to-powder-600 hover:shadow-lg transition-all disabled:opacity-60"
          >
            {saving ? 'Saving...' : editingId ? 'Save Task' : 'Add Task'}
          </button>
          {editingId && (
            <button
              type="button"
              onClick={cancelEdit}
              className="px-6 py-2.5 rounded-lg font-semibold text-slate-700 border border-slate-300 bg-white hover:bg-slate-100"
            >
              Cancel
            </button>
          )}
        </div>
      </form>

      {/* Saved tasks */}
      {tasks.length > 0 && (
        <div className="mt-6 space-y-4">
          {groups
            .filter((group) => group.items.length > 0)
            .map((group) => (
              <div key={group.label}>
                <h3 className="text-sm font-semibold text-slate-700 mb-2">{group.label}</h3>
                <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                  {group.items.map((task) => (
                    <li
                      key={task.id}
                      className={`px-4 py-2.5 text-sm flex items-center gap-3 ${editingId === task.id ? 'bg-powder-50' : ''}`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-dark-blue break-words">{task.title}</p>
                        <p className="text-slate-500 text-xs">
                          {describeSchedule(task)}
                          {task.time ? ` at ${formatTime(task.time)}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => startEdit(task)}
                        className="shrink-0 text-xs font-semibold text-powder-600 hover:text-powder-700"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(task)}
                        className="shrink-0 text-xs font-semibold text-red-600 hover:text-red-700"
                      >
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
        </div>
      )}

      {/* Week to print */}
      <div className="mt-8 pt-6 border-t border-slate-200">
        <h3 className="text-lg font-bold text-dark-blue mb-3">Print a Week</h3>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setWeekStart(addDays(weekStart, -7))}
            aria-label="Previous week"
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
          >
            &larr;
          </button>
          <p className="flex-1 text-center text-sm font-semibold text-dark-blue">
            {formatLongDate(weekDates[0])} &ndash; {formatLongDate(weekDates[6])}
          </p>
          <button
            type="button"
            onClick={() => setWeekStart(addDays(weekStart, 7))}
            aria-label="Next week"
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
          >
            &rarr;
          </button>
        </div>

        <p className="mt-2 text-xs text-center text-slate-500">
          {calendarLoading
            ? 'Loading Google Calendar events...'
            : !calendar?.configured
              ? "Google Calendar isn't connected, so only tasks are shown."
              : calendar.error
                ? null
                : `Google Calendar: ${calendar.events.length} event${calendar.events.length === 1 ? '' : 's'} this week.`}
        </p>
        {!calendarLoading && calendar?.error && (
          <p className="mt-2 p-2.5 rounded-lg text-xs border bg-amber-100 border-amber-300 text-amber-800">
            Calendar events couldn&apos;t be loaded: {calendar.error}
          </p>
        )}

        <ul className="mt-3 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white text-sm">
          {weekDates.map((date, index) => {
            const items = dayItems(tasks, events, date);
            return (
              <li key={date} className="px-4 py-2.5">
                <p className="font-semibold text-dark-blue">
                  {DAY_NAMES[index]}{' '}
                  <span className="font-normal text-slate-500">{formatLongDate(date)}</span>
                </p>
                {items.length === 0 ? (
                  <p className="text-slate-400 text-xs mt-0.5">Nothing scheduled</p>
                ) : (
                  <ul className="mt-0.5 text-slate-600 text-xs space-y-0.5">
                    {items.map((item) => (
                      <li key={item.key} className="flex items-baseline">
                        <span className="w-16 shrink-0 text-slate-500">
                          {item.allDay ? 'All day' : item.time ? formatTime(item.time) : ''}
                        </span>
                        <span className={item.kind === 'event' ? 'text-powder-700' : ''}>
                          {item.kind === 'event' && (
                            <span className="mr-1.5 px-1.5 py-px rounded bg-powder-100 text-powder-700 text-[10px] font-semibold uppercase tracking-wide">
                              Calendar
                            </span>
                          )}
                          {item.title}
                          {item.note && <span className="text-slate-400"> ({item.note})</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>

        <button
          type="button"
          onClick={print}
          disabled={printing}
          className="mt-3 w-full px-6 py-3 rounded-lg font-bold text-white bg-gradient-to-r from-powder-500 to-powder-600 hover:shadow-lg transition-all disabled:opacity-60"
        >
          {printing ? 'Sending...' : 'Print'}
        </button>
      </div>

      {message && (
        <p
          className={`mt-4 p-3 rounded-lg text-sm border ${MESSAGE_STYLES[message.kind]}`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
