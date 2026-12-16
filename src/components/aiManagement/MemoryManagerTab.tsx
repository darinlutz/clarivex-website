'use client';

import { useCallback, useEffect, useState } from 'react';
import { Copy as Duplicate, Download, Merge, Pencil, Pin, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import type { AiConfig } from '@/lib/ai/config';
import type { Memory } from '@/lib/memory/memoryClient';
import type { ConfigResponse, SaveConfig } from './AiManagement';
import { api, Badge, buttonClass, Card, dangerButtonClass, Empty, Field, fmtDate, fmtNum, inputClass, Message, secondaryButtonClass, selectClass, Stat, StatusPill, timeAgo, Toggle } from './primitives';

type Overview =
  | { configured: false; setup: { url: string | null; keySet: boolean } }
  | {
      configured: true;
      setup: { url: string | null; keySet: boolean };
      health: { ok: boolean; enabled: boolean; embeddingModel: string; pgvector: string | null; ollama: { circuitOpen: boolean } };
      namespaces: { id: string; path: string; kind: string }[];
      categories: { id: string; key: string; name: string }[];
      total: number;
      sampled: number;
      byCategory: { name: string; n: number }[];
      bySource: { name: string; n: number }[];
      byNamespace: { name: string; n: number }[];
      recentlyCreated: Memory[];
      recentlyUpdated: Memory[];
    };
type Row = { memory: Memory; score: number | null };
type Retrieval = { kept: { id: string; content: string; namespace: string; score: number }[]; dropped: { id: string; content: string; namespace: string; score: number }[]; context: string | null; tokens: number; mode: string; degraded: string | null; latencyMs: number; threshold: number; limit: number };

const PAGE = 25;

function Distribution({ title, items, total }: { title: string; items: { name: string; n: number }[]; total: number }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-1.5">{title}</div>
      <ul className="space-y-1">
        {items.slice(0, 6).map((i) => (
          <li key={i.name} className="text-xs">
            <div className="flex justify-between"><span className="truncate">{i.name}</span><span className="tabular-nums text-slate-500">{i.n}</span></div>
            <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden"><div className="h-full rounded-full bg-violet-500" style={{ width: `${(i.n / Math.max(1, total)) * 100}%` }} /></div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// The Memory Manager tab: the shared personal memory (RacingCoach's Memory Service, through Clarivex's scoped key),
// browsed, searched, written, edited, deleted, de-duplicated, consolidated, exported and retrieval-tested. Every change
// goes through the Memory API (versioned, tombstoned, with its embeddings and caches invalidated there) and is
// recorded in the audit log here.
export default function MemoryManagerTab({ data, save }: { data: ConfigResponse | null; save: SaveConfig }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState({ q: '', mode: 'hybrid', namespace: '', sort: 'updated' });
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ id: string; content: string; importance: number; isPinned: boolean; version: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const [draftMemory, setDraftMemory] = useState({ content: '', title: '', namespace: '', category: '', importance: 5 });
  const [duplicates, setDuplicates] = useState<{ threshold: number; scanned: number; pairs: { similarity: number; a: Memory; b: Memory }[] } | null>(null);
  const [consolidation, setConsolidation] = useState<{ proposal: string; keepId: string; memories: Memory[]; model: string; execution: string } | null>(null);
  const [retrieval, setRetrieval] = useState<Retrieval | null>(null);
  const [retrievalQ, setRetrievalQ] = useState('');
  const [settings, setSettings] = useState<AiConfig['memory'] | null>(data?.config.memory ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await api<Overview>('/api/ai-management/memory/overview'));
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    }
  }, []);

  const loadList = useCallback(async () => {
    try {
      if (query.q.trim() && query.mode !== 'keyword') {
        setSearching(true);
        const r = await api<{ results: { id: string; score: number | null; memory: Memory | null }[]; degraded: string | null }>('/api/ai-management/memory/search', {
          method: 'POST',
          body: JSON.stringify({ query: query.q, mode: query.mode, namespaces: query.namespace ? [query.namespace] : undefined, limit: 50 }),
        });
        setRows(r.results.filter((x) => x.memory).map((x) => ({ memory: x.memory!, score: x.score })));
        setTotal(r.results.length);
        if (r.degraded) setMessage({ ok: false, text: `Semantic search degraded: ${r.degraded}` });
      } else {
        const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset), sort: query.sort });
        if (query.q.trim()) q.set('q', query.q.trim());
        if (query.namespace) q.set('namespace', query.namespace);
        const r = await api<{ items: Memory[]; total: number }>(`/api/ai-management/memory?${q}`);
        setRows(r.items.map((memory) => ({ memory, score: null })));
        setTotal(r.total);
      }
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setSearching(false);
    }
  }, [query, offset]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the overview once
    void loadOverview();
  }, [loadOverview]);
  useEffect(() => {
    const t = setTimeout(() => void loadList(), 300);
    return () => clearTimeout(t);
  }, [loadList]);

  const act = async (key: string, fn: () => Promise<string | null>) => {
    setBusy(key);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ ok: true, text });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  const refresh = async () => Promise.all([loadList(), loadOverview()]);

  if (overview && !overview.configured) {
    return (
      <Card title="Memory Manager">
        <div className="space-y-2 text-sm text-slate-700">
          <StatusPill status="off">Memory Service not configured</StatusPill>
          <p>Clarivex uses the same personal memory as RacingCoach, through RacingCoach’s Memory API. To connect it:</p>
          <ol className="list-decimal pl-5 space-y-1">
            <li>In RacingCoach’s Memory Manager &gt; System Settings, create an API key for application <code className="bg-slate-100 px-1 rounded">clarivex</code> with scopes read, write, extract and feedback, granted the owner’s namespaces (personal, clarivex, and any project namespaces), never <code>users/</code>.</li>
            <li>Set <code className="bg-slate-100 px-1 rounded">MEMORY_API_KEY</code> (and <code className="bg-slate-100 px-1 rounded">MEMORY_API_URL</code> if not https://racingcoach.app/api/memory/v1) on the Clarivex server and redeploy.</li>
          </ol>
          <p className="text-xs text-slate-500">URL: {overview.setup.url ?? 'invalid'} · key {overview.setup.keySet ? 'set' : 'not set'}</p>
        </div>
      </Card>
    );
  }

  const o = overview && overview.configured ? overview : null;
  const namespaces = o?.namespaces.map((n) => n.path).filter((p) => !p.startsWith('users')) ?? [];
  const settingsChanged = !!data && !!settings && JSON.stringify(settings) !== JSON.stringify(data.config.memory);

  return (
    <div className="space-y-4">
      {message && <Message message={message} />}
      <Card
        title="Shared memory"
        description="One authoritative memory store for Clarivex and RacingCoach (hosted by RacingCoach’s Memory Service). Clarivex sees only the namespaces its key is granted; customers’ own memory is never reachable."
        actions={
          <>
            <button className={secondaryButtonClass} onClick={() => void refresh()}><RefreshCw className="w-4 h-4" /> Refresh</button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a file download from an API route, not a page */}
            <a className={secondaryButtonClass} href="/api/ai-management/memory/export"><Download className="w-4 h-4" /> Export JSON</a>
          </>
        }
      >
        {!o ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
            <div className="grid grid-cols-2 gap-2 content-start">
              <Stat label="Stored memories" value={fmtNum(o.total)} />
              <Stat label="Service" value={<StatusPill status={o.health.ok && o.health.enabled ? 'ok' : 'bad'}>{o.health.enabled ? 'Available' : 'Switched off'}</StatusPill>} />
              <Stat label="Embedding model" value={<span className="text-sm">{o.health.embeddingModel}</span>} hint={o.health.ollama.circuitOpen ? 'Local embeddings down: keyword retrieval' : 'Semantic retrieval on'} />
              <Stat label="Namespaces readable" value={fmtNum(namespaces.length)} />
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Distribution title={`Categories (latest ${o.sampled})`} items={o.byCategory} total={o.sampled} />
              <Distribution title="Source application" items={o.bySource} total={o.sampled} />
              <Distribution title="Namespace" items={o.byNamespace} total={o.sampled} />
            </div>
            <div className="lg:col-span-2 grid gap-4 md:grid-cols-2">
              {[{ title: 'Recently created', list: o.recentlyCreated, at: (m: Memory) => m.createdAt }, { title: 'Recently updated', list: o.recentlyUpdated, at: (m: Memory) => m.updatedAt }].map((block) => (
                <div key={block.title}>
                  <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-1.5">{block.title}</div>
                  <ul className="space-y-1.5">
                    {block.list.slice(0, 5).map((m) => (
                      <li key={m.id} className="text-xs flex gap-2"><span className="text-slate-400 shrink-0 w-14">{timeAgo(block.at(m))}</span><span className="truncate">{m.content}{m.sourceEmail && ` (${m.sourceEmail})`}</span></li>
                    ))}
                    {block.list.length === 0 && <li className="text-xs text-slate-500">None</li>}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>

      {settings && data && (
        <Card title="Memory settings" description="How AI Chat uses memory. Retrieval limits and the threshold are applied to what the Memory Service returns." actions={<button className={buttonClass} disabled={!settingsChanged || !!busy} onClick={() => act('settings', async () => { await save({ ...data.config, memory: settings }, 'memory'); return null; })}>Save memory settings</button>}>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Toggle checked={settings.autoExtract} onChange={(v) => setSettings({ ...settings, autoExtract: v })} label="Automatic memory extraction" description="Chats with Save new memories on are queued for extraction into the Approval Queue" />
            <Toggle checked={settings.consolidationEnabled} onChange={(v) => setSettings({ ...settings, consolidationEnabled: v })} label="Allow consolidation" description="Merging duplicates here" />
            <Field label="Retrieval limit"><input type="number" min={1} max={50} className={inputClass} value={settings.retrievalLimit} onChange={(e) => setSettings({ ...settings, retrievalLimit: Number(e.target.value) })} /></Field>
            <Field label="Relevance threshold" hint="0–1; lower-scoring memories are left out"><input type="number" step={0.05} min={0} max={1} className={inputClass} value={settings.minRelevance} onChange={(e) => setSettings({ ...settings, minRelevance: Number(e.target.value) })} /></Field>
            <Field label="New memories go to">
              <select className={selectClass} value={settings.writeNamespace} onChange={(e) => setSettings({ ...settings, writeNamespace: e.target.value })}>
                {[...new Set([settings.writeNamespace, ...namespaces])].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </Field>
            <Field label="Retention (days)" hint="New memories from Clarivex expire after this; 0 keeps them"><input type="number" min={0} className={inputClass} value={settings.retentionDays} onChange={(e) => setSettings({ ...settings, retentionDays: Number(e.target.value) })} /></Field>
            <Field label="Duplicate threshold" hint="Wording overlap, 0.5–1"><input type="number" step={0.05} min={0.5} max={1} className={inputClass} value={settings.duplicateThreshold} onChange={(e) => setSettings({ ...settings, duplicateThreshold: Number(e.target.value) })} /></Field>
            <div className="md:col-span-2 xl:col-span-4">
              <div className="text-xs font-medium text-slate-600 mb-1">Namespaces AI Chat reads</div>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {[...new Set([...settings.readNamespaces, ...namespaces])].map((n) => (
                  <label key={n} className="text-xs flex items-center gap-1.5">
                    <input type="checkbox" className="accent-powder-600" checked={settings.readNamespaces.includes(n)} onChange={(e) => setSettings({ ...settings, readNamespaces: e.target.checked ? [...settings.readNamespaces, n] : settings.readNamespaces.filter((x) => x !== n) })} />
                    {n}
                  </label>
                ))}
              </div>
            </div>
          </div>
        </Card>
      )}

      <Card
        title="Memories"
        actions={
          <>
            <button className={secondaryButtonClass} onClick={() => setCreating(!creating)}><Plus className="w-4 h-4" /> New memory</button>
            <button className={secondaryButtonClass} disabled={selected.length < 2 || !!busy || !settings?.consolidationEnabled} onClick={() => act('preview', async () => { setConsolidation(await api('/api/ai-management/memory/consolidate', { method: 'POST', body: JSON.stringify({ action: 'preview', ids: selected }) })); return null; })}>
              <Merge className="w-4 h-4" /> Consolidate {selected.length > 1 ? selected.length : ''}
            </button>
          </>
        }
      >
        {creating && (
          <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3 grid gap-2 md:grid-cols-4">
            <div className="md:col-span-4"><textarea className={inputClass} rows={2} placeholder="The memory, as one self-contained fact" value={draftMemory.content} onChange={(e) => setDraftMemory({ ...draftMemory, content: e.target.value })} /></div>
            <input className={inputClass} placeholder="Title (optional)" value={draftMemory.title} onChange={(e) => setDraftMemory({ ...draftMemory, title: e.target.value })} />
            <select className={selectClass} value={draftMemory.namespace} onChange={(e) => setDraftMemory({ ...draftMemory, namespace: e.target.value })}>
              <option value="">{settings?.writeNamespace ?? 'personal'} (default)</option>
              {namespaces.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <select className={selectClass} value={draftMemory.category} onChange={(e) => setDraftMemory({ ...draftMemory, category: e.target.value })}>
              <option value="">Category: automatic</option>
              {o?.categories.map((c) => <option key={c.id} value={c.key}>{c.name}</option>)}
            </select>
            <div className="flex gap-2">
              <input type="number" min={1} max={10} className={inputClass} title="Importance 1-10" value={draftMemory.importance} onChange={(e) => setDraftMemory({ ...draftMemory, importance: Number(e.target.value) })} />
              <button className={buttonClass} disabled={!draftMemory.content.trim() || !!busy} onClick={() => act('create', async () => {
                const r = await api<{ duplicate?: boolean }>('/api/ai-management/memory', { method: 'POST', body: JSON.stringify({ ...draftMemory, namespace: draftMemory.namespace || undefined, category: draftMemory.category || undefined }) });
                setDraftMemory({ content: '', title: '', namespace: '', category: '', importance: 5 });
                setCreating(false);
                await refresh();
                return r.duplicate ? 'That memory already exists.' : 'Memory saved.';
              })}>Save</button>
            </div>
          </div>
        )}
        <div className="grid gap-2 md:grid-cols-[1fr_140px_200px_140px] mb-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
            <input className={`${inputClass} pl-8`} placeholder="Search memories" value={query.q} onChange={(e) => { setQuery({ ...query, q: e.target.value }); setOffset(0); }} />
          </div>
          <select className={selectClass} value={query.mode} onChange={(e) => setQuery({ ...query, mode: e.target.value })} aria-label="Search mode">
            <option value="hybrid">Hybrid</option>
            <option value="semantic">Semantic</option>
            <option value="keyword">Keyword</option>
          </select>
          <select className={selectClass} value={query.namespace} onChange={(e) => { setQuery({ ...query, namespace: e.target.value }); setOffset(0); }} aria-label="Namespace">
            <option value="">All readable namespaces</option>
            {namespaces.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <select className={selectClass} value={query.sort} onChange={(e) => setQuery({ ...query, sort: e.target.value })} aria-label="Sort" disabled={!!query.q.trim() && query.mode !== 'keyword'}>
            <option value="updated">Recently updated</option>
            <option value="created">Recently created</option>
            <option value="importance">Importance</option>
            <option value="accessed">Recently used</option>
          </select>
        </div>
        {searching && <p className="text-xs text-slate-500 mb-2">Searching…</p>}
        <ul className="divide-y divide-slate-100 border-y border-slate-100">
          {rows.map(({ memory: m, score }) => (
            <li key={m.id} className="py-2.5 flex gap-3">
              <input type="checkbox" className="accent-powder-600 mt-1" checked={selected.includes(m.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, m.id] : selected.filter((x) => x !== m.id))} aria-label="Select for consolidation" />
              <div className="flex-1 min-w-0 space-y-1">
                {editing?.id === m.id ? (
                  <div className="space-y-2">
                    <textarea className={inputClass} rows={3} value={editing.content} onChange={(e) => setEditing({ ...editing, content: e.target.value })} />
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="text-xs flex items-center gap-1.5">Importance <input type="number" min={1} max={10} className={`${inputClass} !w-16 !py-1`} value={editing.importance} onChange={(e) => setEditing({ ...editing, importance: Number(e.target.value) })} /></label>
                      <label className="text-xs flex items-center gap-1.5"><input type="checkbox" className="accent-powder-600" checked={editing.isPinned} onChange={(e) => setEditing({ ...editing, isPinned: e.target.checked })} /> Pinned</label>
                      <button className={buttonClass} disabled={!editing.content.trim() || !!busy} onClick={() => act('edit', async () => {
                        await api(`/api/ai-management/memory/${m.id}`, { method: 'PATCH', body: JSON.stringify({ content: editing.content, importance: editing.importance, isPinned: editing.isPinned, expectedVersion: editing.version }) });
                        setEditing(null);
                        await loadList();
                        return 'Memory updated.';
                      })}>Save</button>
                      <button className={secondaryButtonClass} onClick={() => setEditing(null)}><X className="w-4 h-4" /> Cancel</button>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-dark-blue">{m.title && !m.content.startsWith(m.title) ? <strong>{m.title}: </strong> : null}{m.content}{m.sourceEmail && ` (${m.sourceEmail})`}</p>
                )}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                  {score !== null && <span className="font-semibold text-powder-700 tabular-nums">{score.toFixed(3)}</span>}
                  <Badge>{m.namespacePath}</Badge>
                  <Badge tone="violet">{m.categoryName}</Badge>
                  {m.isPinned && <Badge tone="blue"><Pin className="w-3 h-3 mr-0.5" />pinned</Badge>}
                  {m.isLocked && <Badge tone="amber">locked</Badge>}
                  {m.isSensitive && <Badge tone="red">sensitive</Badge>}
                  <span>importance {m.importance}</span>
                  <span>· from {m.sourceApplication}</span>
                  <span>· created {fmtDate(m.createdAt)}</span>
                  <span>· updated {timeAgo(m.updatedAt)}</span>
                  <span>· used {m.accessCount}×</span>
                  {m.expiresAt && <span>· expires {fmtDate(m.expiresAt)}</span>}
                  <span>· v{m.version}</span>
                </div>
              </div>
              {editing?.id !== m.id && (
                <div className="flex items-start gap-1 shrink-0">
                  <button className={`${secondaryButtonClass} !px-2 !py-1`} title={m.isLocked ? 'Locked in RacingCoach' : 'Edit'} disabled={m.isLocked} onClick={() => setEditing({ id: m.id, content: m.content, importance: m.importance, isPinned: m.isPinned, version: m.version })}><Pencil className="w-3.5 h-3.5" /></button>
                  <button className={`${dangerButtonClass} !px-2 !py-1`} title="Delete" disabled={!!busy || m.isLocked} onClick={() => {
                    if (!window.confirm('Delete this memory? Clarivex and RacingCoach will stop retrieving it at once.')) return;
                    const permanent = window.confirm('Delete permanently as well? OK removes it for good (tombstoned, so it can’t be re-created by extraction); Cancel keeps it restorable in RacingCoach.');
                    void act('delete', async () => {
                      await api(`/api/ai-management/memory/${m.id}${permanent ? '?permanent=true' : ''}`, { method: 'DELETE' });
                      setSelected(selected.filter((x) => x !== m.id));
                      await refresh();
                      return permanent ? 'Memory permanently deleted.' : 'Memory deleted.';
                    });
                  }}><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              )}
            </li>
          ))}
        </ul>
        {rows.length === 0 && <Empty>{query.q ? 'No memories match.' : 'No memories yet.'}</Empty>}
        {!(query.q.trim() && query.mode !== 'keyword') && total > PAGE && (
          <div className="flex justify-between items-center mt-3 text-sm">
            <span className="text-slate-500">{offset + 1}–{Math.min(offset + PAGE, total)} of {fmtNum(total)}</span>
            <div className="flex gap-2">
              <button className={secondaryButtonClass} disabled={offset === 0} onClick={() => setOffset(offset - PAGE)}>Previous</button>
              <button className={secondaryButtonClass} disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next</button>
            </div>
          </div>
        )}
      </Card>

      {consolidation && (
        <Card title="Consolidate memories" description={`Proposed by ${consolidation.execution === 'local' ? 'the local model' : 'the cloud model'} ${consolidation.model}. Review the text; nothing changes until you apply it.`}>
          <div className="grid gap-4 lg:grid-cols-2">
            <ul className="space-y-1.5 text-xs">
              {consolidation.memories.map((m) => (
                <li key={m.id} className={`rounded-md border p-2 ${m.id === consolidation.keepId ? 'border-powder-300 bg-powder-50' : 'border-slate-200'}`}>
                  <label className="flex items-start gap-2">
                    <input type="radio" name="keep" checked={m.id === consolidation.keepId} onChange={() => setConsolidation({ ...consolidation, keepId: m.id })} className="mt-0.5 accent-powder-600" />
                    <span><span className="text-slate-500">{m.id === consolidation.keepId ? 'Keep · ' : 'Delete · '}{m.namespacePath} · v{m.version}</span><br />{m.content}</span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="space-y-2">
              <textarea className={inputClass} rows={8} value={consolidation.proposal} onChange={(e) => setConsolidation({ ...consolidation, proposal: e.target.value })} />
              <div className="flex gap-2">
                <button className={buttonClass} disabled={!consolidation.proposal.trim() || !!busy} onClick={() => window.confirm(`Replace the kept memory’s text and delete the other ${consolidation.memories.length - 1}?`) && act('apply', async () => {
                  await api('/api/ai-management/memory/consolidate', { method: 'POST', body: JSON.stringify({ action: 'apply', ids: consolidation.memories.map((m) => m.id), keepId: consolidation.keepId, content: consolidation.proposal, versions: Object.fromEntries(consolidation.memories.map((m) => [m.id, m.version])) }) });
                  setConsolidation(null);
                  setSelected([]);
                  setDuplicates(null);
                  await refresh();
                  return 'Consolidated.';
                })}><Merge className="w-4 h-4" /> Apply</button>
                <button className={secondaryButtonClass} onClick={() => setConsolidation(null)}>Cancel</button>
              </div>
            </div>
          </div>
        </Card>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Duplicate detection" description="Pairs whose wording overlaps at or over the threshold, among the latest 600 memories. No model call." actions={<button className={secondaryButtonClass} disabled={!!busy} onClick={() => act('dups', async () => { const r = await api<NonNullable<typeof duplicates>>('/api/ai-management/memory/duplicates'); setDuplicates(r); return `${r.pairs.length} likely duplicate pairs among ${r.scanned} memories.`; })}><Duplicate className="w-4 h-4" /> Find duplicates</button>}>
          {!duplicates ? <Empty>Run a scan to find duplicates.</Empty> : duplicates.pairs.length === 0 ? <Empty>No duplicates at {duplicates.threshold}.</Empty> : (
            <ul className="space-y-2 max-h-96 overflow-y-auto">
              {duplicates.pairs.map((p) => (
                <li key={`${p.a.id}${p.b.id}`} className="rounded-md border border-slate-200 p-2 text-xs space-y-1">
                  <div className="flex justify-between items-center"><span className="font-semibold text-powder-700">{(p.similarity * 100).toFixed(0)}% overlap</span>
                    <button className={`${secondaryButtonClass} !py-1 !text-xs`} disabled={!settings?.consolidationEnabled || !!busy} onClick={() => act('preview', async () => { setConsolidation(await api('/api/ai-management/memory/consolidate', { method: 'POST', body: JSON.stringify({ action: 'preview', ids: [p.a.id, p.b.id] }) })); return null; })}><Merge className="w-3 h-3" /> Consolidate</button>
                  </div>
                  <p>{p.a.content}</p>
                  <p className="text-slate-600">{p.b.content}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Retrieval testing" description="Exactly what AI Chat would put in front of the model for this question.">
          <div className="flex gap-2">
            <input className={inputClass} placeholder="A question" value={retrievalQ} onChange={(e) => setRetrievalQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && retrievalQ.trim() && act('retrieve', async () => { setRetrieval(await api('/api/ai-management/memory/retrieve', { method: 'POST', body: JSON.stringify({ query: retrievalQ }) })); return null; })} />
            <button className={buttonClass} disabled={!retrievalQ.trim() || !!busy} onClick={() => act('retrieve', async () => { setRetrieval(await api('/api/ai-management/memory/retrieve', { method: 'POST', body: JSON.stringify({ query: retrievalQ }) })); return null; })}>Test</button>
          </div>
          {retrieval && (
            <div className="mt-3 space-y-2 text-xs">
              <div className="flex flex-wrap gap-2"><Badge>{retrieval.mode}</Badge><Badge>{retrieval.latencyMs} ms</Badge><Badge>threshold {retrieval.threshold}</Badge><Badge>limit {retrieval.limit}</Badge><Badge>~{retrieval.tokens} tokens</Badge></div>
              {retrieval.degraded && <p className="text-amber-700">{retrieval.degraded}</p>}
              <div className="font-medium text-dark-blue">Kept</div>
              {retrieval.kept.length === 0 && <p className="text-slate-500">Nothing over the threshold.</p>}
              {retrieval.kept.map((m) => <p key={m.id}><span className="font-semibold text-powder-700 tabular-nums">{m.score.toFixed(3)}</span> {m.content} <span className="text-slate-500">({m.namespace})</span></p>)}
              {retrieval.dropped.length > 0 && (
                <>
                  <div className="font-medium text-slate-500">Left out</div>
                  {retrieval.dropped.map((m) => <p key={m.id} className="text-slate-500"><span className="tabular-nums">{m.score.toFixed(3)}</span> {m.content}</p>)}
                </>
              )}
              {retrieval.context && <details><summary className="cursor-pointer text-slate-500">Context block sent to the model</summary><pre className="mt-1 whitespace-pre-wrap bg-slate-50 border border-slate-200 rounded p-2">{retrieval.context}</pre></details>}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
