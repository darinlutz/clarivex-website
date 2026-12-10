'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Download, RefreshCw } from 'lucide-react';
import type { ActivityView } from '@/lib/ai/activity';
import { api, Badge, Card, Empty, fmtMs, fmtNum, fmtUsd, inputClass, Message, secondaryButtonClass, selectClass, Stat } from './primitives';

type Page = {
  items: ActivityView[];
  total: number;
  summary: { total: number; succeeded: number; failed: number; local: number; cloud: number; failovers: number; avgMs: number | null; inputTokens: number; outputTokens: number; estimatedCostUsd: number };
  facets: { models: string[]; providers: string[] };
};

const PAGE = 50;
const statusTone = (s: string) => (s === 'success' ? 'green' : s === 'canceled' ? 'slate' : s === 'refused' ? 'amber' : 'red') as 'green' | 'slate' | 'amber' | 'red';

// The Activity Log tab: every AI request, filtered, sorted and paged on the server, with each request's attempts on
// expanding its row. Nothing here contains a prompt or an answer: the log never stores them.
export default function ActivityLogTab({ features }: { features: { id: string; label: string }[] }) {
  const [filters, setFilters] = useState({ from: '', to: '', feature: '', provider: '', model: '', execution: '', status: '', failover: '' });
  const [sort, setSort] = useState({ by: 'at', dir: 'desc' as 'asc' | 'desc' });
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const query = useCallback(
    (extra: Record<string, string> = {}) => {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(filters)) if (v) q.set(k, k === 'from' || k === 'to' ? new Date(v).toISOString() : v);
      q.set('sort', sort.by);
      q.set('direction', sort.dir);
      for (const [k, v] of Object.entries(extra)) q.set(k, v);
      return q.toString();
    },
    [filters, sort]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setPage(await api<Page>(`/api/ai-management/activity?${query({ limit: String(PAGE), offset: String(offset) })}`));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [query, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  const setFilter = (k: keyof typeof filters, v: string) => {
    setFilters({ ...filters, [k]: v });
    setOffset(0);
  };
  const sortBy = (by: string) => {
    setSort((s) => ({ by, dir: s.by === by && s.dir === 'desc' ? 'asc' : 'desc' }));
    setOffset(0);
  };
  const th = (by: string, label: string, right = false) => (
    <th className={`px-3 py-2 font-medium ${right ? 'text-right' : ''}`}>
      <button className="inline-flex items-center gap-1 hover:text-powder-700" onClick={() => sortBy(by)}>
        {label}
        {sort.by === by && <span aria-hidden>{sort.dir === 'desc' ? '↓' : '↑'}</span>}
      </button>
    </th>
  );
  const s = page?.summary;
  const featureLabel = (id: string) => features.find((f) => f.id === id)?.label ?? id;

  return (
    <div className="space-y-4">
      <Card
        title="Activity log"
        description="Every AI request: local, cloud, embeddings and memory work. Costs are estimates at list price, not billed amounts; local requests have no external API charge. Prompts, answers and credentials are never logged."
        actions={
          <>
            <button className={secondaryButtonClass} onClick={() => void load()} disabled={loading}><RefreshCw className="w-4 h-4" /> Refresh</button>
            <a className={secondaryButtonClass} href={`/api/ai-management/activity/export?${query()}`}><Download className="w-4 h-4" /> Export CSV</a>
          </>
        }
      >
        <div className="grid gap-2 grid-cols-2 md:grid-cols-4 xl:grid-cols-8">
          <input type="datetime-local" className={inputClass} aria-label="From" value={filters.from} onChange={(e) => setFilter('from', e.target.value)} />
          <input type="datetime-local" className={inputClass} aria-label="To" value={filters.to} onChange={(e) => setFilter('to', e.target.value)} />
          <select className={selectClass} aria-label="Feature" value={filters.feature} onChange={(e) => setFilter('feature', e.target.value)}>
            <option value="">All features</option>
            {features.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
          <select className={selectClass} aria-label="Provider" value={filters.provider} onChange={(e) => setFilter('provider', e.target.value)}>
            <option value="">All providers</option>
            {(page?.facets.providers ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <select className={selectClass} aria-label="Model" value={filters.model} onChange={(e) => setFilter('model', e.target.value)}>
            <option value="">All models</option>
            {(page?.facets.models ?? []).map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <select className={selectClass} aria-label="Execution" value={filters.execution} onChange={(e) => setFilter('execution', e.target.value)}>
            <option value="">Local and cloud</option>
            <option value="local">Local</option>
            <option value="cloud">Cloud</option>
          </select>
          <select className={selectClass} aria-label="Status" value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
            <option value="">Any status</option>
            {['success', 'failed', 'canceled', 'refused'].map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
          <select className={selectClass} aria-label="Failover" value={filters.failover} onChange={(e) => setFilter('failover', e.target.value)}>
            <option value="">Failover or not</option>
            <option value="true">Failed over</option>
            <option value="false">No failover</option>
          </select>
        </div>

        {s && (
          <div className="grid gap-2 grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 mt-4">
            <Stat label="Requests" value={fmtNum(s.total)} />
            <Stat label="Succeeded" value={fmtNum(s.succeeded)} tone="good" />
            <Stat label="Failed" value={fmtNum(s.failed)} tone={s.failed ? 'bad' : 'default'} />
            <Stat label="Local / cloud" value={`${fmtNum(s.local)} / ${fmtNum(s.cloud)}`} />
            <Stat label="Failovers" value={fmtNum(s.failovers)} tone={s.failovers ? 'warn' : 'default'} />
            <Stat label="Avg duration" value={fmtMs(s.avgMs)} />
            <Stat label="Tokens in / out" value={`${fmtNum(s.inputTokens)} / ${fmtNum(s.outputTokens)}`} />
            <Stat label="Est. cost" value={fmtUsd(s.estimatedCostUsd)} hint="Estimated" />
          </div>
        )}
        {error && <div className="mt-3"><Message message={{ ok: false, text: error }} /></div>}

        <div className="overflow-x-auto -mx-5 mt-4">
          <table className="w-full min-w-[1000px] text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200">
                <th className="w-8" />
                {th('at', 'Time')}
                {th('feature', 'Feature')}
                {th('provider', 'Provider')}
                {th('model', 'Model')}
                {th('tokens', 'Tokens', true)}
                {th('cost', 'Est. cost', true)}
                {th('duration', 'Duration', true)}
                {th('status', 'Status')}
                <th className="px-3 py-2 font-medium">Failover</th>
                <th className="px-3 py-2 font-medium">Context</th>
              </tr>
            </thead>
            <tbody>
              {page?.items.map((a) => (
                <Fragment key={a.requestId}>
                  <tr className="border-b border-slate-100 hover:bg-slate-50 cursor-pointer" onClick={() => setOpen(open === a.requestId ? null : a.requestId)}>
                    <td className="pl-3 text-slate-400">{open === a.requestId ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}</td>
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums text-xs">{new Date(a.at).toLocaleString()}</td>
                    <td className="px-3 py-2">
                      {featureLabel(a.feature)}
                      {a.operation !== 'chat' && <span className="ml-1"><Badge>{a.operation}</Badge></span>}
                      {a.temporary && <span className="ml-1"><Badge tone="violet">temporary</Badge></span>}
                    </td>
                    <td className="px-3 py-2">{a.actualProvider ? <Badge tone={a.execution === 'local' ? 'blue' : 'amber'}>{a.actualProvider}</Badge> : '—'}</td>
                    <td className="px-3 py-2 text-xs font-mono">{a.actualModel ?? a.requestedModel ?? '—'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtNum(a.totalTokens)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{a.execution === 'local' ? <span className="text-slate-500 text-xs">no API charge</span> : fmtUsd(a.costUsd, true)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtMs(a.durationMs)}</td>
                    <td className="px-3 py-2"><Badge tone={statusTone(a.status)}>{a.status}</Badge>{a.errorCategory && <span className="block text-[11px] text-slate-500">{a.errorCategory}</span>}</td>
                    <td className="px-3 py-2">{a.failover ? <Badge tone="amber">{a.failoverReason ?? 'yes'}</Badge> : <span className="text-slate-400">—</span>}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">{a.memoriesRetrieved || a.chunksRetrieved ? `${a.memoriesRetrieved} mem · ${a.chunksRetrieved} docs` : (a.memoryStatus ?? '—')}</td>
                  </tr>
                  {open === a.requestId && (
                    <tr className="bg-slate-50 border-b border-slate-200">
                      <td />
                      <td colSpan={10} className="px-3 py-3">
                        <div className="grid gap-4 md:grid-cols-2 text-xs">
                          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                            <dt className="text-slate-500">Request ID</dt><dd className="font-mono">{a.requestId}</dd>
                            <dt className="text-slate-500">Correlation ID</dt><dd className="font-mono">{a.correlationId ?? '—'}</dd>
                            <dt className="text-slate-500">User</dt><dd>{a.user ?? '—'}</dd>
                            <dt className="text-slate-500">Policy</dt><dd>{a.policy ?? '—'}</dd>
                            <dt className="text-slate-500">Requested</dt><dd>{a.requestedProvider ?? '—'} · {a.requestedModel ?? '—'}</dd>
                            <dt className="text-slate-500">Actual</dt><dd>{a.actualProvider ?? '—'} · {a.actualModel ?? '—'} ({a.execution ?? '—'})</dd>
                            <dt className="text-slate-500">Tokens</dt><dd>{fmtNum(a.inputTokens)} in · {fmtNum(a.outputTokens)} out</dd>
                            <dt className="text-slate-500">Streamed</dt><dd>{a.streamed ? 'yes' : 'no'}</dd>
                            <dt className="text-slate-500">Memory</dt><dd>{a.memoryStatus ?? '—'} · {a.memoriesRetrieved} memories · {a.chunksRetrieved} document chunks</dd>
                          </dl>
                          <div>
                            <div className="text-slate-500 mb-1">Attempts</div>
                            {a.attempts.length === 0 ? (
                              <span className="text-slate-500">None (refused before any model was tried)</span>
                            ) : (
                              <ol className="space-y-1">
                                {a.attempts.map((t, i) => (
                                  <li key={i} className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-slate-400">{i + 1}.</span>
                                    <Badge tone={t.outcome === 'success' ? 'green' : t.outcome === 'skipped' ? 'slate' : t.outcome === 'canceled' ? 'slate' : 'red'}>{t.outcome}</Badge>
                                    <span>{t.role}</span>
                                    <span className="font-mono">{t.provider} · {t.model}</span>
                                    {t.reason && <span className="text-slate-500">({t.reason})</span>}
                                    <span className="text-slate-500">{fmtMs(t.durationMs)}{t.retries ? ` · ${t.retries} retries` : ''}</span>
                                  </li>
                                ))}
                              </ol>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {page && page.items.length === 0 && <Empty>No AI activity matches these filters.</Empty>}
        </div>

        {page && page.total > PAGE && (
          <div className="flex items-center justify-between mt-4 text-sm">
            <span className="text-slate-500">{offset + 1}–{Math.min(offset + PAGE, page.total)} of {fmtNum(page.total)}</span>
            <div className="flex gap-2">
              <button className={secondaryButtonClass} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
              <button className={secondaryButtonClass} disabled={offset + PAGE >= page.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
