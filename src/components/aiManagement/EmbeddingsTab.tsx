'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, FileUp, RefreshCw, RotateCcw, Search, Trash2 } from 'lucide-react';
import type { AiConfig } from '@/lib/ai/config';
import type { DocumentView } from '@/lib/knowledge/knowledge';
import type { ConfigResponse, SaveConfig } from './AiManagement';
import { api, Badge, buttonClass, Card, dangerButtonClass, Empty, Field, fmtBytes, fmtDate, fmtMs, fmtNum, fmtUsd, inputClass, Message, secondaryButtonClass, selectClass, Stat, StatusPill } from './primitives';

const NAMESPACES = ['personal', 'clarivex', 'talkninja', 'racingcoach'] as const;
const NS_LABELS: Record<string, string> = { personal: 'Personal', clarivex: 'Clarivex', talkninja: 'TalkNinja', racingcoach: 'RacingCoach' };

type Stats = {
  model: string;
  modelInfo: { provider: string; label: string; dimensions: number; pricePerMillion: number };
  version: string;
  documents: { total: number; indexed: number; failed: number; pending: number; stale: number };
  vectors: { total: number; active: number };
  storageBytes: number;
  byNamespace: { namespace: string; documents: number; chunks: number }[];
  recentOperations: { requestId: string; at: string; status: string; errorCategory: string | null; tokens: number | null; costUsd: number | null; durationMs: number; model: string | null; correlationId: string | null }[];
  estimatedCost30dUsd: number;
  tokens30d: number;
};
type Hit = { documentId?: string; id?: string; title: string; namespace: string; ordinal?: number; content: string; similarity: number; source: string };
type Chunk = { ordinal: number; content: string; model: string; dimensions: number; version: string; tokens: number };

const statusTone = (s: string) => (s === 'indexed' ? 'green' : s === 'failed' ? 'red' : 'amber') as 'green' | 'red' | 'amber';

// The Embeddings tab: the knowledge base's model and status, its documents (upload, add text, inspect, reindex, delete),
// semantic search over them or over the shared memory's own index, and similarity and embedding tests. Changing the
// model never mixes vectors: old ones are ignored until the controlled reindex replaces them.
export default function EmbeddingsTab({ data, save }: { data: ConfigResponse | null; save: SaveConfig }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [docs, setDocs] = useState<{ items: DocumentView[]; total: number }>({ items: [], total: 0 });
  const [filter, setFilter] = useState({ namespace: '', status: '', source: '', q: '' });
  const [offset, setOffset] = useState(0);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [embedding, setEmbedding] = useState<AiConfig['embedding'] | null>(data?.config.embedding ?? null);
  const [upload, setUpload] = useState({ namespace: 'personal', title: '', metadata: '' });
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState({ namespace: 'personal', title: '', text: '' });
  const [openDoc, setOpenDoc] = useState<string | null>(null);
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const [searchQ, setSearchQ] = useState({ query: '', source: 'knowledge', namespaces: [...NAMESPACES] as string[], minSimilarity: '' });
  const [results, setResults] = useState<{ hits: Hit[]; mode: string; degraded: string | null; searched?: number } | null>(null);
  const [pair, setPair] = useState({ a: '', b: '' });
  const [similarity, setSimilarity] = useState<{ similarity: number; model: string } | null>(null);
  const [embedText, setEmbedText] = useState('');
  const [vector, setVector] = useState<{ model: string; dimensions: number; norm: number; preview: number[]; tokens: number | null; costUsd: number | null } | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ limit: '25', offset: String(offset) });
    for (const [k, v] of Object.entries(filter)) if (v) q.set(k, v);
    try {
      const r = await api<{ stats: Stats; documents: { items: DocumentView[]; total: number } }>(`/api/ai-management/knowledge?${q}`);
      setStats(r.stats);
      setDocs(r.documents);
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    }
  }, [filter, offset]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 200);
    return () => clearTimeout(t);
  }, [load]);

  const act = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    setMessage(null);
    try {
      const text = await fn();
      setMessage({ ok: true, text });
      await load();
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const saveEmbedding = async () => {
    if (!data || !embedding) return;
    const modelChange = embedding.model !== data.config.embedding.model;
    if (modelChange && !window.confirm(`Switch the embedding model to ${embedding.model}? Existing vectors won’t be searched until the documents are reindexed with it.`)) return;
    setBusy('settings');
    await save({ ...data.config, embedding }, 'embeddings');
    setBusy(null);
    await load();
  };

  const reindexAll = () =>
    act('reindex', async () => {
      let total = 0;
      let failed = 0;
      for (let i = 0; i < 100; i++) {
        const r = await api<{ reindexed: number; failed: number; remaining: number }>('/api/ai-management/knowledge/reindex', { method: 'POST' });
        total += r.reindexed;
        failed += r.failed;
        if (r.remaining === 0 || r.reindexed + r.failed === 0) break;
      }
      return `Reindexed ${total} documents${failed ? `; ${failed} failed (see the list)` : ''}.`;
    });

  const doUpload = () =>
    act('upload', async () => {
      if (!file) throw new Error('Choose a file');
      const form = new FormData();
      form.set('file', file);
      form.set('namespace', upload.namespace);
      if (upload.title.trim()) form.set('title', upload.title);
      if (upload.metadata.trim()) form.set('metadata', upload.metadata);
      const r = await api<{ document: DocumentView; duplicate: boolean }>('/api/ai-management/knowledge', { method: 'POST', body: form });
      setFile(null);
      setUpload({ ...upload, title: '', metadata: '' });
      return r.duplicate ? 'That document is already in this namespace.' : r.document.status === 'indexed' ? `Indexed “${r.document.title}” in ${r.document.chunkCount} chunks.` : `Added, but indexing failed: ${r.document.error}`;
    });

  const doText = () =>
    act('text', async () => {
      const r = await api<{ document: DocumentView; duplicate: boolean }>('/api/ai-management/knowledge', { method: 'POST', body: JSON.stringify(text) });
      setText({ ...text, title: '', text: '' });
      return r.duplicate ? 'That text is already in this namespace.' : r.document.status === 'indexed' ? `Indexed in ${r.document.chunkCount} chunks.` : `Added, but indexing failed: ${r.document.error}`;
    });

  const toggleDoc = async (id: string) => {
    if (openDoc === id) return setOpenDoc(null);
    setOpenDoc(id);
    setChunks([]);
    try {
      setChunks((await api<{ chunks: Chunk[] }>(`/api/ai-management/knowledge/${id}`)).chunks);
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    }
  };

  const runSearch = () =>
    act('search', async () => {
      const r = await api<{ hits: Hit[]; mode: string; degraded: string | null; searched?: number }>('/api/ai-management/knowledge/search', {
        method: 'POST',
        body: JSON.stringify({ query: searchQ.query, source: searchQ.source, namespaces: searchQ.namespaces, limit: 15, minSimilarity: searchQ.minSimilarity === '' ? undefined : Number(searchQ.minSimilarity) }),
      });
      setResults(r);
      return `${r.hits.length} results (${r.mode}${r.searched !== undefined ? `, ${fmtNum(r.searched)} chunks compared` : ''}).`;
    });

  const s = stats;
  const pending = s ? s.documents.stale + s.documents.failed + s.documents.pending : 0;
  const changed = !!data && !!embedding && JSON.stringify(embedding) !== JSON.stringify(data.config.embedding);

  return (
    <div className="space-y-4">
      {message && <Message message={message} />}
      <Card
        title="Embedding service"
        description="Vectors for the Clarivex knowledge base. Memories have their own index in the shared Memory Service."
        actions={<button className={secondaryButtonClass} onClick={() => void load()}><RefreshCw className="w-4 h-4" /> Refresh</button>}
      >
        <div className="grid gap-3 grid-cols-2 md:grid-cols-4 xl:grid-cols-8">
          <Stat label="Provider" value={s ? (s.modelInfo.provider === 'local' ? 'Local (Mac)' : 'OpenAI') : '—'} />
          <Stat label="Model" value={<span className="text-sm">{s?.model ?? '—'}</span>} hint={s ? `version ${s.version}` : undefined} />
          <Stat label="Dimensions" value={fmtNum(s?.modelInfo.dimensions)} />
          <Stat label="Indexed vectors" value={fmtNum(s?.vectors.active)} hint={s && s.vectors.total !== s.vectors.active ? `${fmtNum(s.vectors.total - s.vectors.active)} on an older model` : undefined} />
          <Stat label="Documents" value={fmtNum(s?.documents.total)} hint={s ? `${fmtNum(s.documents.indexed)} indexed` : undefined} />
          <Stat label="Storage" value={s ? fmtBytes(s.storageBytes) : '—'} />
          <Stat label="Needs indexing" value={fmtNum(pending)} tone={pending ? 'warn' : 'good'} hint={s ? `${s.documents.failed} failed · ${s.documents.stale} stale` : undefined} />
          <Stat label="Est. cost (30 d)" value={fmtUsd(s?.estimatedCost30dUsd)} hint={s ? `${fmtNum(s.tokens30d)} tokens` : undefined} />
        </div>
        {s && s.byNamespace.length > 0 && (
          <div className="flex flex-wrap gap-2 mt-3">
            {s.byNamespace.map((n) => <Badge key={n.namespace}>{NS_LABELS[n.namespace] ?? n.namespace}: {n.documents} docs · {fmtNum(n.chunks)} chunks</Badge>)}
          </div>
        )}
        {embedding && data && (
          <div className="mt-5 pt-4 border-t border-slate-100 grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end">
            <div className="lg:col-span-2">
              <Field label="Embedding model" hint="Never switched automatically. Changing it starts a controlled reindex.">
                <select className={selectClass} value={embedding.model} onChange={(e) => setEmbedding({ ...embedding, model: e.target.value as AiConfig['embedding']['model'] })}>
                  {Object.entries(data.catalog.embeddingModels).map(([id, m]) => <option key={id} value={id}>{m.label} · {m.dimensions} dims{m.pricePerMillion ? ` · $${m.pricePerMillion}/M` : ''}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Chunk size (chars)"><input type="number" className={inputClass} value={embedding.chunkChars} onChange={(e) => setEmbedding({ ...embedding, chunkChars: Number(e.target.value) })} /></Field>
            <Field label="Overlap (chars)"><input type="number" className={inputClass} value={embedding.chunkOverlap} onChange={(e) => setEmbedding({ ...embedding, chunkOverlap: Number(e.target.value) })} /></Field>
            <Field label="Results for chat"><input type="number" className={inputClass} value={embedding.maxResults} onChange={(e) => setEmbedding({ ...embedding, maxResults: Number(e.target.value) })} /></Field>
            <Field label="Min. similarity"><input type="number" step={0.05} className={inputClass} value={embedding.minSimilarity} onChange={(e) => setEmbedding({ ...embedding, minSimilarity: Number(e.target.value) })} /></Field>
            <div className="lg:col-span-6 flex flex-wrap gap-2">
              <button className={buttonClass} onClick={saveEmbedding} disabled={!changed || !!busy}>Save embedding settings</button>
              <button className={secondaryButtonClass} onClick={reindexAll} disabled={!!busy || !pending}><RotateCcw className="w-4 h-4" /> {busy === 'reindex' ? 'Reindexing…' : `Reindex ${pending ? `${pending} documents` : '(nothing to do)'}`}</button>
            </div>
          </div>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Upload a document" description="Text, Markdown, CSV, JSON, HTML, XML or PDF, up to 10 MB. It’s chunked and embedded at once.">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="File"><input type="file" accept=".txt,.md,.markdown,.csv,.json,.html,.htm,.xml,.log,.pdf" className="text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
            <Field label="Namespace">
              <select className={selectClass} value={upload.namespace} onChange={(e) => setUpload({ ...upload, namespace: e.target.value })}>{NAMESPACES.map((n) => <option key={n} value={n}>{NS_LABELS[n]}</option>)}</select>
            </Field>
            <Field label="Title (optional)"><input className={inputClass} value={upload.title} onChange={(e) => setUpload({ ...upload, title: e.target.value })} /></Field>
            <Field label="Metadata (JSON, optional)"><input className={inputClass} placeholder='{"project": "clarivex"}' value={upload.metadata} onChange={(e) => setUpload({ ...upload, metadata: e.target.value })} /></Field>
          </div>
          <button className={`${buttonClass} mt-3`} onClick={doUpload} disabled={!file || !!busy}><FileUp className="w-4 h-4" /> {busy === 'upload' ? 'Indexing…' : 'Upload and index'}</button>
        </Card>
        <Card title="Add text to the knowledge base">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Title"><input className={inputClass} value={text.title} onChange={(e) => setText({ ...text, title: e.target.value })} /></Field>
            <Field label="Namespace">
              <select className={selectClass} value={text.namespace} onChange={(e) => setText({ ...text, namespace: e.target.value })}>{NAMESPACES.map((n) => <option key={n} value={n}>{NS_LABELS[n]}</option>)}</select>
            </Field>
          </div>
          <textarea className={`${inputClass} mt-3`} rows={4} placeholder="Paste or write the text" value={text.text} onChange={(e) => setText({ ...text, text: e.target.value })} />
          <button className={`${buttonClass} mt-3`} onClick={doText} disabled={!text.text.trim() || !!busy}>{busy === 'text' ? 'Indexing…' : 'Add and index'}</button>
        </Card>
      </div>

      <Card title="Documents" description="Expand a document to inspect its chunks.">
        <div className="grid gap-2 grid-cols-2 md:grid-cols-4 mb-3">
          <input className={inputClass} placeholder="Search titles" value={filter.q} onChange={(e) => { setFilter({ ...filter, q: e.target.value }); setOffset(0); }} />
          <select className={selectClass} value={filter.namespace} onChange={(e) => { setFilter({ ...filter, namespace: e.target.value }); setOffset(0); }}>
            <option value="">All namespaces</option>
            {NAMESPACES.map((n) => <option key={n} value={n}>{NS_LABELS[n]}</option>)}
          </select>
          <select className={selectClass} value={filter.status} onChange={(e) => { setFilter({ ...filter, status: e.target.value }); setOffset(0); }}>
            <option value="">Any status</option>
            {['indexed', 'failed', 'pending', 'indexing'].map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
          <select className={selectClass} value={filter.source} onChange={(e) => { setFilter({ ...filter, source: e.target.value }); setOffset(0); }}>
            <option value="">Uploads and text</option>
            <option value="upload">Uploads</option>
            <option value="text">Text</option>
          </select>
        </div>
        <div className="overflow-x-auto -mx-5">
          <table className="w-full min-w-[860px] text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200">
                <th className="w-8" /><th className="px-3 py-2">Title</th><th className="px-3 py-2">Namespace</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Model</th><th className="px-3 py-2 text-right">Chunks</th><th className="px-3 py-2">Added</th><th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {docs.items.map((d) => (
                <Fragment key={d.id}>
                  <tr className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="pl-3"><button onClick={() => toggleDoc(d.id)} aria-label="Show chunks" className="text-slate-400">{openDoc === d.id ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}</button></td>
                    <td className="px-3 py-2"><div className="font-medium text-dark-blue">{d.title}</div><div className="text-[11px] text-slate-500">{d.fileName ?? 'text'} · {fmtBytes(d.sizeBytes)}{Object.keys(d.metadata).length ? ` · ${JSON.stringify(d.metadata).slice(0, 60)}` : ''}</div></td>
                    <td className="px-3 py-2"><Badge>{NS_LABELS[d.namespace]}</Badge></td>
                    <td className="px-3 py-2"><Badge tone={statusTone(d.status)}>{d.status}</Badge>{d.stale && <span className="ml-1"><Badge tone="amber">stale model</Badge></span>}{d.error && <div className="text-[11px] text-red-700 max-w-[220px] truncate" title={d.error}>{d.error}</div>}</td>
                    <td className="px-3 py-2 text-xs font-mono">{d.embeddingModel ?? '—'}{d.dimensions ? ` (${d.dimensions})` : ''}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{d.chunkCount}</td>
                    <td className="px-3 py-2 text-xs">{fmtDate(d.createdAt)}</td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <button className={`${secondaryButtonClass} !px-2 !py-1`} title="Reindex" disabled={!!busy} onClick={() => act(`re-${d.id}`, async () => { const r = await api<{ document: DocumentView }>(`/api/ai-management/knowledge/${d.id}/reindex`, { method: 'POST' }); return r.document.status === 'indexed' ? 'Reindexed.' : `Reindexing failed: ${r.document.error}`; })}><RotateCcw className="w-3.5 h-3.5" /></button>
                        <button className={`${dangerButtonClass} !px-2 !py-1`} title="Delete" disabled={!!busy} onClick={() => window.confirm(`Delete “${d.title}” and all its embeddings?`) && act(`del-${d.id}`, async () => { await api(`/api/ai-management/knowledge/${d.id}`, { method: 'DELETE' }); return 'Deleted with its embeddings.'; })}><Trash2 className="w-3.5 h-3.5" /></button>
                      </div>
                    </td>
                  </tr>
                  {openDoc === d.id && (
                    <tr className="bg-slate-50 border-b border-slate-200">
                      <td colSpan={8} className="px-5 py-3">
                        {chunks.length === 0 ? <p className="text-xs text-slate-500">No chunks (yet).</p> : (
                          <ol className="space-y-2 max-h-80 overflow-y-auto">
                            {chunks.map((c) => (
                              <li key={c.ordinal} className="text-xs rounded-md bg-white border border-slate-200 p-2">
                                <div className="text-slate-500 mb-1">Part {c.ordinal + 1} · ~{c.tokens} tokens · {c.model} ({c.dimensions}) {c.version}</div>
                                <p className="whitespace-pre-wrap text-dark-blue">{c.content}</p>
                              </li>
                            ))}
                          </ol>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {docs.items.length === 0 && <Empty>No documents match.</Empty>}
        </div>
        {docs.total > 25 && (
          <div className="flex justify-between items-center mt-3 text-sm">
            <span className="text-slate-500">{offset + 1}–{Math.min(offset + 25, docs.total)} of {docs.total}</span>
            <div className="flex gap-2">
              <button className={secondaryButtonClass} disabled={offset === 0} onClick={() => setOffset(offset - 25)}>Previous</button>
              <button className={secondaryButtonClass} disabled={offset + 25 >= docs.total} onClick={() => setOffset(offset + 25)}>Next</button>
            </div>
          </div>
        )}
      </Card>

      <Card title="Semantic search" description="Search the knowledge base, or the shared memory’s own semantic index (RacingCoach’s embeddings, through the Memory API, in the namespaces Clarivex is granted).">
        <div className="grid gap-3 md:grid-cols-[1fr_180px_120px_auto] items-end">
          <Field label="Query"><input className={inputClass} value={searchQ.query} onChange={(e) => setSearchQ({ ...searchQ, query: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && searchQ.query.trim() && runSearch()} /></Field>
          <Field label="Search in">
            <select className={selectClass} value={searchQ.source} onChange={(e) => setSearchQ({ ...searchQ, source: e.target.value })}>
              <option value="knowledge">Knowledge base</option>
              <option value="memory">Shared memory index</option>
            </select>
          </Field>
          <Field label="Min. similarity"><input type="number" step={0.05} className={inputClass} placeholder="default" value={searchQ.minSimilarity} disabled={searchQ.source !== 'knowledge'} onChange={(e) => setSearchQ({ ...searchQ, minSimilarity: e.target.value })} /></Field>
          <button className={buttonClass} disabled={!searchQ.query.trim() || !!busy} onClick={runSearch}><Search className="w-4 h-4" /> Search</button>
        </div>
        {searchQ.source === 'knowledge' && (
          <div className="flex flex-wrap gap-3 mt-2">
            {NAMESPACES.map((n) => (
              <label key={n} className="text-xs flex items-center gap-1.5">
                <input type="checkbox" className="accent-powder-600" checked={searchQ.namespaces.includes(n)} onChange={(e) => setSearchQ({ ...searchQ, namespaces: e.target.checked ? [...searchQ.namespaces, n] : searchQ.namespaces.filter((x) => x !== n) })} />
                {NS_LABELS[n]}
              </label>
            ))}
          </div>
        )}
        {results && (
          <div className="mt-4 space-y-2">
            {results.degraded && <p className="text-xs text-amber-700">{results.degraded}</p>}
            {results.hits.length === 0 && <Empty>No results over the similarity threshold.</Empty>}
            {results.hits.map((h, i) => (
              <div key={`${h.documentId ?? h.id}-${h.ordinal ?? i}`} className="rounded-lg border border-slate-200 p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs mb-1">
                  <span className="font-semibold text-powder-700 tabular-nums">{h.similarity.toFixed(3)}</span>
                  <span className="font-medium text-dark-blue">{h.title || 'Memory'}</span>
                  <Badge>{NS_LABELS[h.namespace] ?? h.namespace}</Badge>
                  {h.ordinal !== undefined && <span className="text-slate-500">part {h.ordinal + 1}</span>}
                  <Badge tone={h.source === 'memory' ? 'violet' : 'blue'}>{h.source}</Badge>
                </div>
                <p className="text-xs text-slate-700 whitespace-pre-wrap line-clamp-4">{h.content}</p>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Semantic similarity test" description="Cosine similarity of two texts with the active model.">
          <div className="grid gap-2">
            <textarea className={inputClass} rows={2} placeholder="First text" value={pair.a} onChange={(e) => setPair({ ...pair, a: e.target.value })} />
            <textarea className={inputClass} rows={2} placeholder="Second text" value={pair.b} onChange={(e) => setPair({ ...pair, b: e.target.value })} />
          </div>
          <div className="flex items-center gap-3 mt-3">
            <button className={buttonClass} disabled={!pair.a.trim() || !pair.b.trim() || !!busy} onClick={() => act('sim', async () => { const r = await api<{ similarity: number; model: string }>('/api/ai-management/knowledge/similarity', { method: 'POST', body: JSON.stringify(pair) }); setSimilarity(r); return 'Compared.'; })}>Compare</button>
            {similarity && <span className="text-sm"><strong className="tabular-nums text-powder-700">{similarity.similarity.toFixed(4)}</strong> <span className="text-slate-500">({similarity.model})</span></span>}
          </div>
        </Card>
        <Card title="Generate an embedding" description="See the vector a text becomes.">
          <textarea className={inputClass} rows={2} value={embedText} onChange={(e) => setEmbedText(e.target.value)} />
          <button className={`${buttonClass} mt-3`} disabled={!embedText.trim() || !!busy} onClick={() => act('embed', async () => { setVector(await api('/api/ai-management/knowledge/embed', { method: 'POST', body: JSON.stringify({ text: embedText }) })); return 'Embedded.'; })}>Generate</button>
          {vector && (
            <div className="mt-3 text-xs space-y-1">
              <div className="flex flex-wrap gap-2"><Badge>{vector.model}</Badge><Badge>{vector.dimensions} dimensions</Badge><Badge>norm {vector.norm.toFixed(4)}</Badge><Badge>{fmtNum(vector.tokens)} tokens</Badge><Badge>{fmtUsd(vector.costUsd, true)} est.</Badge></div>
              <p className="font-mono text-slate-600 break-all">[{vector.preview.map((x) => x.toFixed(4)).join(', ')}, …]</p>
            </div>
          )}
        </Card>
      </div>

      <Card title="Recent embedding operations">
        <div className="overflow-x-auto -mx-5">
          <table className="w-full min-w-[700px] text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200"><th className="px-5 py-2">Time</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Model</th><th className="px-3 py-2">For</th><th className="px-3 py-2 text-right">Tokens</th><th className="px-3 py-2 text-right">Est. cost</th><th className="px-3 py-2 text-right">Duration</th></tr></thead>
            <tbody>
              {(s?.recentOperations ?? []).map((o) => (
                <tr key={o.requestId} className="border-b border-slate-100">
                  <td className="px-5 py-1.5 text-xs">{fmtDate(o.at)}</td>
                  <td className="px-3 py-1.5"><StatusPill status={o.status === 'success' ? 'ok' : 'bad'}>{o.status}{o.errorCategory ? ` · ${o.errorCategory}` : ''}</StatusPill></td>
                  <td className="px-3 py-1.5 text-xs font-mono">{o.model ?? '—'}</td>
                  <td className="px-3 py-1.5 text-xs text-slate-500">{o.correlationId ?? '—'}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtNum(o.tokens)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtUsd(o.costUsd, true)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtMs(o.durationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!s?.recentOperations.length && <Empty>No embedding operations yet.</Empty>}
        </div>
      </Card>
    </div>
  );
}
