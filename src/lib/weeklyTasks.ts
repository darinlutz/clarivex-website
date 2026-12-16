import { query } from './db';
import { ensureUserSchema } from './users';
import type { TaskRecurrence, WeeklyTask } from './weeklyReport';

// The Admin page's Weekly Tasks (clarivex."WeeklyTasks"): every-day tasks,
// tasks that repeat on one weekday, and one-time tasks on a date. Each Admin
// has their own list. Printing turns a week of them into a print job
// (src/lib/weeklyReport.ts, src/lib/printJobs.ts).

export const MAX_TASKS_PER_USER = 500;

let tableReady: Promise<void> | null = null;

function ensureWeeklyTasksTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await ensureUserSchema();
      await query(`CREATE TABLE IF NOT EXISTS clarivex."WeeklyTasks" (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES clarivex."Users"(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        task_time TIME,
        recurrence TEXT NOT NULL CHECK (recurrence IN ('daily', 'weekly', 'once')),
        day_of_week SMALLINT CHECK (day_of_week BETWEEN 1 AND 7),
        task_date DATE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CHECK (
          (recurrence = 'daily' AND day_of_week IS NULL AND task_date IS NULL) OR
          (recurrence = 'weekly' AND day_of_week IS NOT NULL AND task_date IS NULL) OR
          (recurrence = 'once' AND day_of_week IS NULL AND task_date IS NOT NULL)
        )
      )`);
      await query('CREATE INDEX IF NOT EXISTS weekly_tasks_user_idx ON clarivex."WeeklyTasks" (user_id, id)');
    })().catch((error) => {
      tableReady = null;
      throw error;
    });
  }
  return tableReady;
}

// TIME and DATE are selected as text so pg never turns them into a JS Date in
// the server's time zone.
const TASK_COLUMNS = `id, title, left(task_time::text, 5) AS task_time, recurrence, day_of_week,
  to_char(task_date, 'YYYY-MM-DD') AS task_date`;

function rowToTask(row: Record<string, unknown>): WeeklyTask {
  return {
    id: Number(row.id),
    title: row.title as string,
    time: (row.task_time as string | null) ?? null,
    recurrence: row.recurrence as TaskRecurrence,
    dayOfWeek: row.day_of_week == null ? null : Number(row.day_of_week),
    date: (row.task_date as string | null) ?? null,
  };
}

export async function listWeeklyTasks(userId: number): Promise<WeeklyTask[]> {
  await ensureWeeklyTasksTable();
  const rows = await query(`SELECT ${TASK_COLUMNS} FROM clarivex."WeeklyTasks" WHERE user_id = $1 ORDER BY id`, [
    userId,
  ]);
  return rows.map(rowToTask);
}

export async function countWeeklyTasks(userId: number): Promise<number> {
  await ensureWeeklyTasksTable();
  const [row] = await query('SELECT count(*)::int AS n FROM clarivex."WeeklyTasks" WHERE user_id = $1', [userId]);
  return Number(row.n);
}

export async function createWeeklyTask(userId: number, task: Omit<WeeklyTask, 'id'>): Promise<WeeklyTask> {
  await ensureWeeklyTasksTable();
  const [row] = await query(
    `INSERT INTO clarivex."WeeklyTasks" (user_id, title, task_time, recurrence, day_of_week, task_date)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${TASK_COLUMNS}`,
    [userId, task.title, task.time, task.recurrence, task.dayOfWeek, task.date]
  );
  return rowToTask(row);
}

export async function updateWeeklyTask(
  userId: number,
  id: number,
  task: Omit<WeeklyTask, 'id'>
): Promise<WeeklyTask | null> {
  await ensureWeeklyTasksTable();
  const [row] = await query(
    `UPDATE clarivex."WeeklyTasks"
     SET title = $3, task_time = $4, recurrence = $5, day_of_week = $6, task_date = $7
     WHERE id = $1 AND user_id = $2
     RETURNING ${TASK_COLUMNS}`,
    [id, userId, task.title, task.time, task.recurrence, task.dayOfWeek, task.date]
  );
  return row ? rowToTask(row) : null;
}

export async function deleteWeeklyTask(userId: number, id: number): Promise<boolean> {
  await ensureWeeklyTasksTable();
  const rows = await query('DELETE FROM clarivex."WeeklyTasks" WHERE id = $1 AND user_id = $2 RETURNING id', [
    id,
    userId,
  ]);
  return rows.length > 0;
}

