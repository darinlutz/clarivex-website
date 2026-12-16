import { createHash, timingSafeEqual } from 'node:crypto';
import { query } from './db';
import { ensureUserSchema } from './users';

// Remote printing from the Admin page to the owner's home printer.
//
// The deployed site can't reach a printer on a home network, so it never
// tries: the Admin page queues a job here (clarivex."PrintJobs"), and the
// print agent on the owner's Mac (scripts/print-agent.mjs) polls
// /api/print-agent/claim, prints with `lp`, and reports back to
// /api/print-agent/complete. Only outbound requests leave the home network.

export const MAX_PRINT_TEXT_LENGTH = 10_000;

export type PrintJobStatus = 'queued' | 'printing' | 'printed' | 'failed';

export type PrintJob = {
  id: number;
  text: string;
  status: PrintJobStatus;
  error: string | null;
  createdAt: string;
  createdBy: string | null;
  printedAt: string | null;
};

let tableReady: Promise<void> | null = null;

function ensurePrintJobsTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await ensureUserSchema();
      await query(`CREATE TABLE IF NOT EXISTS clarivex."PrintJobs" (
        id SERIAL PRIMARY KEY,
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        error TEXT,
        created_by INTEGER REFERENCES clarivex."Users"(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        claimed_at TIMESTAMPTZ,
        printed_at TIMESTAMPTZ
      )`);
      await query('CREATE INDEX IF NOT EXISTS print_jobs_status_idx ON clarivex."PrintJobs" (status, id)');
    })().catch((error) => {
      tableReady = null;
      throw error;
    });
  }
  return tableReady;
}

function rowToJob(row: Record<string, unknown>): PrintJob {
  return {
    id: Number(row.id),
    text: row.text as string,
    status: row.status as PrintJobStatus,
    error: (row.error as string | null) ?? null,
    createdAt: new Date(row.created_at as string).toISOString(),
    createdBy: (row.user_name as string | null | undefined) ?? null,
    printedAt: row.printed_at ? new Date(row.printed_at as string).toISOString() : null,
  };
}

export async function createPrintJob(text: string, userId: number): Promise<PrintJob> {
  await ensurePrintJobsTable();
  const [row] = await query(
    `INSERT INTO clarivex."PrintJobs" (text, created_by) VALUES ($1, $2) RETURNING *`,
    [text, userId]
  );
  return rowToJob(row);
}

export async function listRecentPrintJobs(limit = 10): Promise<PrintJob[]> {
  await ensurePrintJobsTable();
  const rows = await query(
    `SELECT j.*, u.user_name FROM clarivex."PrintJobs" j
     LEFT JOIN clarivex."Users" u ON u.id = j.created_by
     ORDER BY j.id DESC LIMIT $1`,
    [limit]
  );
  return rows.map(rowToJob);
}

// Hands the oldest queued job to the print agent and marks it printing.
// SKIP LOCKED keeps two agents (or two polls) from getting the same job.
export async function claimNextPrintJob(): Promise<PrintJob | null> {
  await ensurePrintJobsTable();
  const [row] = await query(
    `UPDATE clarivex."PrintJobs" SET status = 'printing', claimed_at = now()
     WHERE id = (
       SELECT id FROM clarivex."PrintJobs" WHERE status = 'queued'
       ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     RETURNING *`
  );
  return row ? rowToJob(row) : null;
}

// Records the agent's result. Only a job that is printing can be completed.
export async function completePrintJob(id: number, ok: boolean, error: string | null): Promise<boolean> {
  await ensurePrintJobsTable();
  const rows = await query(
    `UPDATE clarivex."PrintJobs"
     SET status = $2, error = $3, printed_at = CASE WHEN $2 = 'printed' THEN now() ELSE NULL END
     WHERE id = $1 AND status = 'printing'
     RETURNING id`,
    [id, ok ? 'printed' : 'failed', ok ? null : (error || 'Unknown error').slice(0, 1000)]
  );
  return rows.length > 0;
}

// The print agent authenticates with the shared PRINT_AGENT_SECRET in the
// x-print-agent-secret header. Compared as hashes so the check takes the same
// time whatever the guess.
export function isPrintAgentRequest(request: Request): boolean {
  const secret = process.env.PRINT_AGENT_SECRET;
  const given = request.headers.get('x-print-agent-secret');
  if (!secret || !given) return false;
  const a = createHash('sha256').update(secret).digest();
  const b = createHash('sha256').update(given).digest();
  return timingSafeEqual(a, b);
}
