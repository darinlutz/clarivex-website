import { query } from '../db';
import { ensureAiSchema } from './schema';

function searchParamsOf(request: Request) {
  const u = new URL(request.url).searchParams;
  return {
    str: (k: string, max = 200) => {
      const v = u.get(k);
      return v && v.length <= max ? v : undefined;
    },
    num: (k: string) => {
      const v = u.get(k);
      const n = v === null || v === '' ? NaN : Number(v);
      return Number.isFinite(n) ? n : undefined;
    },
    bool: (k: string) => (u.get(k) === 'true' ? true : u.get(k) === 'false' ? false : undefined),
  };
}

// The AI activity log (clarivex."AiActivity", docs/ai-management.md): one row per AI request, local, cloud, embedding
// or memory work, written by the gateway whether it succeeded or not. Like RacingCoach's AiInferenceEvents it never
// holds a prompt, an answer, a credential or a header: only what ran where, how long, how many tokens, the estimated
// list-price cost, and each attempt's outcome. Costs are estimates (cost_usd), never what the provider billed.

export type Attempt = {
  provider: string;
  model: string;
  role: 'primary' | 'fallback';
  outcome: 'success' | 'failed' | 'skipped' | 'canceled';
  reason: string | null;
  durationMs: number;
  retries: number;
};

export type ActivityRow = {
  requestId: string;
  correlationId: string | null;
  feature: string;
  operation: 'chat' | 'embedding' | 'test' | 'image';
  userId: number | null;
  requestedProvider: string | null;
  requestedModel: string | null;
  actualProvider: string | null;
  actualModel: string | null;
  execution: 'local' | 'cloud' | null;
  policy: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  durationMs: number;
  status: 'success' | 'failed' | 'canceled' | 'refused';
  errorCategory: string | null;
  failover: boolean;
  failoverReason: string | null;
  attempts: Attempt[];
  memoryStatus: string | null;
  memoriesRetrieved: number;
  chunksRetrieved: number;
  streamed: boolean;
  temporary: boolean;
};

// Never fails the call it records
export async function recordActivity(row: ActivityRow): Promise<void> {
  try {
    await ensureAiSchema();
    const total = row.inputTokens === null && row.outputTokens === null ? null : (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
    await query(
      `INSERT INTO clarivex."AiActivity" (request_id, correlation_id, feature, operation, user_id, requested_provider, requested_model, actual_provider,
        actual_model, execution, policy, input_tokens, output_tokens, total_tokens, cost_usd, duration_ms, status, error_category, failover,
        failover_reason, attempts, memory_status, memories_retrieved, chunks_retrieved, streamed, temporary)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
       ON CONFLICT (request_id) DO NOTHING`,
      [
        row.requestId,
        row.correlationId?.slice(0, 100) ?? null,
        row.feature,
        row.operation,
        row.userId,
        row.requestedProvider,
        row.requestedModel,
        row.actualProvider,
        row.actualModel?.slice(0, 200) ?? null,
        row.execution,
        row.policy,
        row.inputTokens,
        row.outputTokens,
        total,
        row.costUsd,
        Math.round(row.durationMs),
        row.status,
        row.errorCategory,
        row.failover,
        row.failoverReason,
        JSON.stringify(row.attempts),
        row.memoryStatus,
        row.memoriesRetrieved,
        row.chunksRetrieved,
        row.streamed,
        row.temporary,
      ]
    );
    // Now and then, drop rows over 400 days old
    if (Math.random() < 0.002) await query(`DELETE FROM clarivex."AiActivity" WHERE at < now() - interval '400 days'`);
  } catch (error) {
    console.error('AI activity log write failed:', error);
  }
}

export type ActivityFilters = {
  from?: string;
  to?: string;
  feature?: string;
  provider?: string;
  model?: string;
  execution?: 'local' | 'cloud';
  status?: string;
  failover?: boolean;
  sort?: string;
  direction?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
};

// The filters in a request's query string
export function activityFilters(request: Request): ActivityFilters {
  const p = searchParamsOf(request);
  const execution = p.str('execution');
  return {
    from: p.str('from', 40),
    to: p.str('to', 40),
    feature: p.str('feature', 60),
    provider: p.str('provider', 40),
    model: p.str('model', 120),
    execution: execution === 'local' || execution === 'cloud' ? execution : undefined,
    status: p.str('status', 20),
    failover: p.bool('failover'),
    sort: p.str('sort', 20),
    direction: p.str('direction') === 'asc' ? 'asc' : 'desc',
    limit: p.num('limit'),
    offset: p.num('offset'),
  };
}

const SORTS: Record<string, string> = {
  at: 'a.at',
  feature: 'a.feature',
  provider: 'a.actual_provider',
  model: 'a.actual_model',
  tokens: 'a.total_tokens',
  cost: 'a.cost_usd',
  duration: 'a.duration_ms',
  status: 'a.status',
};

function whereOf(f: ActivityFilters) {
  const params: unknown[] = [];
  const where: string[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const date = (v: string | undefined) => (v && !Number.isNaN(new Date(v).getTime()) ? new Date(v).toISOString() : null);
  const from = date(f.from);
  const to = date(f.to);
  if (from) where.push(`a.at >= ${p(from)}::timestamptz`);
  if (to) where.push(`a.at < ${p(to)}::timestamptz`);
  if (f.feature) where.push(`a.feature = ${p(f.feature)}`);
  if (f.provider) where.push(`a.actual_provider = ${p(f.provider)}`);
  if (f.model) where.push(`a.actual_model = ${p(f.model)}`);
  if (f.execution) where.push(`a.execution = ${p(f.execution)}`);
  if (f.status) where.push(`a.status = ${p(f.status)}`);
  if (typeof f.failover === 'boolean') where.push(`a.failover = ${p(f.failover)}`);
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

const toView = (r: Record<string, unknown>) => ({
  requestId: r.request_id as string,
  correlationId: r.correlation_id as string | null,
  at: (r.at as Date).toISOString(),
  feature: r.feature as string,
  operation: r.operation as string,
  user: (r.user_name as string | null) ?? null,
  requestedProvider: r.requested_provider as string | null,
  requestedModel: r.requested_model as string | null,
  actualProvider: r.actual_provider as string | null,
  actualModel: r.actual_model as string | null,
  execution: r.execution as string | null,
  policy: r.policy as string | null,
  inputTokens: r.input_tokens as number | null,
  outputTokens: r.output_tokens as number | null,
  totalTokens: r.total_tokens as number | null,
  costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
  durationMs: r.duration_ms as number | null,
  status: r.status as string,
  errorCategory: r.error_category as string | null,
  failover: r.failover as boolean,
  failoverReason: r.failover_reason as string | null,
  attempts: r.attempts as Attempt[],
  memoryStatus: r.memory_status as string | null,
  memoriesRetrieved: r.memories_retrieved as number,
  chunksRetrieved: r.chunks_retrieved as number,
  streamed: r.streamed as boolean,
  temporary: r.temporary as boolean,
});
export type ActivityView = ReturnType<typeof toView>;

export async function listActivity(f: ActivityFilters) {
  await ensureAiSchema();
  const { sql, params } = whereOf(f);
  const sort = SORTS[f.sort ?? 'at'] ?? SORTS.at;
  const dir = f.direction === 'asc' ? 'ASC' : 'DESC';
  const limit = Math.min(500, Math.max(1, f.limit ?? 50));
  const offset = Math.max(0, f.offset ?? 0);
  const [rows, [summary]] = await Promise.all([
    query(
      `SELECT a.*, u.user_name FROM clarivex."AiActivity" a LEFT JOIN clarivex."Users" u ON u.id = a.user_id ${sql}
       ORDER BY ${sort} ${dir} NULLS LAST, a.id DESC LIMIT ${limit} OFFSET ${offset}`,
      params
    ),
    query<Record<string, string | null>>(
      `SELECT count(*) AS total, count(*) FILTER (WHERE status = 'success') AS succeeded, count(*) FILTER (WHERE status <> 'success') AS failed,
        count(*) FILTER (WHERE execution = 'local') AS local, count(*) FILTER (WHERE execution = 'cloud') AS cloud,
        count(*) FILTER (WHERE failover) AS failovers, round(avg(duration_ms)) AS avg_ms, sum(input_tokens) AS input_tokens,
        sum(output_tokens) AS output_tokens, sum(cost_usd) AS cost_usd
       FROM clarivex."AiActivity" a ${sql}`,
      params
    ),
  ]);
  const n = (v: string | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
  return {
    items: rows.map(toView),
    total: n(summary.total),
    summary: {
      total: n(summary.total),
      succeeded: n(summary.succeeded),
      failed: n(summary.failed),
      local: n(summary.local),
      cloud: n(summary.cloud),
      failovers: n(summary.failovers),
      avgMs: summary.avg_ms === null ? null : n(summary.avg_ms),
      inputTokens: n(summary.input_tokens),
      outputTokens: n(summary.output_tokens),
      estimatedCostUsd: n(summary.cost_usd),
    },
  };
}

// The values the filters offer
export async function activityFacets() {
  await ensureAiSchema();
  const rows = await query<{ kind: string; value: string }>(
    `SELECT DISTINCT 'model' AS kind, actual_model AS value FROM clarivex."AiActivity" WHERE actual_model IS NOT NULL AND at > now() - interval '90 days'
     UNION SELECT DISTINCT 'provider', actual_provider FROM clarivex."AiActivity" WHERE actual_provider IS NOT NULL AND at > now() - interval '90 days'`
  );
  return { models: rows.filter((r) => r.kind === 'model').map((r) => r.value).sort(), providers: rows.filter((r) => r.kind === 'provider').map((r) => r.value).sort() };
}

const CSV_COLUMNS = [
  'at', 'requestId', 'correlationId', 'feature', 'operation', 'user', 'requestedProvider', 'requestedModel', 'actualProvider', 'actualModel', 'execution',
  'policy', 'inputTokens', 'outputTokens', 'totalTokens', 'costUsd', 'durationMs', 'status', 'errorCategory', 'failover', 'failoverReason',
  'memoryStatus', 'memoriesRetrieved', 'chunksRetrieved', 'streamed', 'temporary',
] as const;

// A cell a spreadsheet would run as a formula (= + - @) gets a leading quote
const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function activityCsv(f: ActivityFilters): Promise<string> {
  const lines = [`${CSV_COLUMNS.join(',')},estimatedCost`];
  let offset = 0;
  for (;;) {
    const page = await listActivity({ ...f, limit: 500, offset });
    for (const item of page.items) lines.push([...CSV_COLUMNS.map((c) => csvCell(item[c])), 'estimated list price'].join(','));
    offset += page.items.length;
    if (page.items.length < 500 || offset >= 50_000) break;
  }
  return `${lines.join('\n')}\n`;
}

// The Overview's figures: requests today, this week (7 days) and this month (30 days), and the totals for 30 days
export async function overviewStats() {
  await ensureAiSchema();
  const [row] = await query<Record<string, string | null>>(
    `SELECT
       count(*) FILTER (WHERE at >= date_trunc('day', now())) AS today,
       count(*) FILTER (WHERE at >= now() - interval '7 days') AS week,
       count(*) AS month,
       count(*) FILTER (WHERE execution = 'local') AS local,
       count(*) FILTER (WHERE execution = 'cloud') AS cloud,
       count(*) FILTER (WHERE status = 'success') AS succeeded,
       count(*) FILTER (WHERE status <> 'success') AS failed,
       round(avg(duration_ms) FILTER (WHERE status = 'success')) AS avg_ms,
       sum(input_tokens) AS input_tokens,
       sum(output_tokens) AS output_tokens,
       sum(cost_usd) FILTER (WHERE execution = 'cloud') AS cost_usd,
       count(*) FILTER (WHERE failover) AS failovers,
       max(at) FILTER (WHERE execution = 'local' AND status = 'success') AS last_local
     FROM clarivex."AiActivity" WHERE at >= now() - interval '30 days'`
  );
  const n = (v: string | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
  const daily = await query<{ day: Date; local: string; cloud: string; failed: string }>(
    `SELECT date_trunc('day', at) AS day, count(*) FILTER (WHERE execution = 'local') AS local, count(*) FILTER (WHERE execution = 'cloud') AS cloud,
       count(*) FILTER (WHERE status <> 'success') AS failed
     FROM clarivex."AiActivity" WHERE at >= now() - interval '14 days' GROUP BY 1 ORDER BY 1`
  );
  return {
    today: n(row.today),
    week: n(row.week),
    month: n(row.month),
    local: n(row.local),
    cloud: n(row.cloud),
    succeeded: n(row.succeeded),
    failed: n(row.failed),
    avgMs: row.avg_ms === null ? null : n(row.avg_ms),
    inputTokens: n(row.input_tokens),
    outputTokens: n(row.output_tokens),
    estimatedCloudCostUsd: n(row.cost_usd),
    failovers: n(row.failovers),
    lastLocalSuccessAt: row.last_local ? new Date(row.last_local).toISOString() : null,
    daily: daily.map((d) => ({ day: d.day.toISOString().slice(0, 10), local: Number(d.local), cloud: Number(d.cloud), failed: Number(d.failed) })),
  };
}
