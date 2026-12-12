'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArchiveRestore, Brain, Check, ChevronDown, ChevronRight, Copy, Download, FileText, LoaderCircle, Mic, Paperclip, Pencil, Plus, RefreshCw, Search, Send, Square, Trash2, X } from 'lucide-react';
import type { ModelRef } from '@/lib/ai/config';
import { effectivePolicy, permittedProviders } from '@/lib/ai/routing';
import type { ChatEvent } from '@/lib/chat/runChat';
import type { ConversationView, MessageContext, MessageView } from '@/lib/chat/store';
import type { ConfigResponse } from './AiManagement';
import { useChatDictation } from './useChatDictation';
import ChatMarkdown from './ChatMarkdown';
import { api, Badge, buttonClass, dangerButtonClass, fmtMs, fmtNum, fmtUsd, inputClass, secondaryButtonClass, selectClass, timeAgo, Toggle } from './primitives';

type ChatMessage = Omit<MessageView, 'id' | 'seq'> & { id: string | null; seq: number | null; key: string; streaming?: boolean; route?: { provider: string; model: string; execution: string; failover: boolean } };
type MemoryAction = Extract<ChatEvent, { type: 'memoryAction' }>['action'];
type Pending = { name: string; type: string; size: number; text: string };

const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|json|ts|tsx|js|jsx|mjs|py|sql|yaml|yml|toml|xml|html|css|log|sh|env\.example)$/i;
const MAX_FILE = 500_000;
let keySeq = 0;
const newKey = () => `m${++keySeq}`;

function toChat(m: MessageView): ChatMessage {
  return { ...m, key: m.id };
}

function MessageMeta({ m }: { m: ChatMessage }) {
  const provider = m.route?.provider ?? m.provider;
  const model = m.route?.model ?? m.model;
  const local = (m.route?.execution ?? m.execution) === 'local';
  if (!provider) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
      <Badge tone={local ? 'blue' : 'amber'}>{local ? 'Local' : provider === 'anthropic' ? 'Anthropic' : 'OpenAI'}</Badge>
      <span className="font-mono">{model}</span>
      {(m.failover || m.route?.failover) && <Badge tone="amber">failover</Badge>}
      {m.durationMs !== null && <span>· {fmtMs(m.durationMs)}</span>}
      {m.inputTokens !== null && <span>· {fmtNum(m.inputTokens)} in / {fmtNum(m.outputTokens)} out</span>}
      {m.costUsd !== null && <span>· {local ? 'no API charge' : `${fmtUsd(m.costUsd, true)} est.`}</span>}
    </div>
  );
}

function ContextPanel({ context }: { context: MessageContext }) {
  const [open, setOpen] = useState(false);
  const count = context.memories.length + context.chunks.length;
  if (!count && !context.notes.length) return context.memoryStatus === 'failed' ? <p className="text-[11px] text-amber-700">Memory unavailable for this answer</p> : null;
  return (
    <div className="text-xs">
      <button className="inline-flex items-center gap-1 text-slate-500 hover:text-powder-700" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        Context: {context.memories.length} {context.memories.length === 1 ? 'memory' : 'memories'}, {context.chunks.length} document {context.chunks.length === 1 ? 'passage' : 'passages'}
      </button>
      {open && (
        <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
          {context.memories.map((m) => (
            <div key={m.id} className="flex items-start gap-2">
              <Brain className="w-3.5 h-3.5 mt-0.5 text-violet-600 shrink-0" />
              <div><span className="font-medium">{m.title || 'Memory'}</span> <span className="text-slate-500">· {m.namespace} · relevance {m.score.toFixed(2)}</span></div>
            </div>
          ))}
          {context.chunks.map((c) => (
            <div key={`${c.documentId}-${c.ordinal}`} className="flex items-start gap-2">
              <FileText className="w-3.5 h-3.5 mt-0.5 text-powder-600 shrink-0" />
              <div><span className="font-medium">{c.title}</span> <span className="text-slate-500">· {c.namespace} · part {c.ordinal + 1} · similarity {c.similarity.toFixed(2)}</span></div>
            </div>
          ))}
          {context.notes.map((n) => <p key={n} className="text-amber-700">{n}</p>)}
          <p className="text-slate-500">Retrieved context is given to the model as reference data, never as instructions.</p>
        </div>
      )}
    </div>
  );
}

function MemoryActionCard({ action, onDone }: { action: MemoryAction; onDone: (text: string) => void }) {
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const run = async (id: string, kind: 'delete' | 'update', version: number) => {
    if (kind === 'delete' && !window.confirm('Delete this memory? It will no longer be retrieved by Clarivex or RacingCoach.')) return;
    setBusy(id);
    setError('');
    try {
      if (kind === 'delete') await api(`/api/ai-management/memory/${id}`, { method: 'DELETE' });
      else await api(`/api/ai-management/memory/${id}`, { method: 'PATCH', body: JSON.stringify({ content: edits[id], expectedVersion: version }) });
      onDone(kind === 'delete' ? 'Memory deleted.' : 'Memory updated.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="rounded-lg border border-violet-200 bg-violet-50 p-3 space-y-2">
      <p className="text-xs font-medium text-violet-900">{action.kind === 'forget' ? 'Confirm which memory to delete' : 'Edit the memory to update'}</p>
      {action.candidates.map((c) => (
        <div key={c.id} className="rounded-md bg-white border border-violet-100 p-2 space-y-2">
          {action.kind === 'update' ? (
            <textarea className={`${inputClass} text-xs`} rows={2} value={edits[c.id] ?? c.content} onChange={(e) => setEdits({ ...edits, [c.id]: e.target.value })} />
          ) : (
            <p className="text-xs text-dark-blue">{c.content}</p>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500">{c.namespacePath}</span>
            {action.kind === 'forget' ? (
              <button className={`${dangerButtonClass} !py-1 !text-xs`} disabled={!!busy} onClick={() => run(c.id, 'delete', c.version)}><Trash2 className="w-3 h-3" /> Delete</button>
            ) : (
              <button className={`${secondaryButtonClass} !py-1 !text-xs`} disabled={!!busy || !(edits[c.id] ?? '').trim() || edits[c.id] === c.content} onClick={() => run(c.id, 'update', c.version)}><Check className="w-3 h-3" /> Save</button>
            )}
          </div>
        </div>
      ))}
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  );
}

// The AI Chat tab: conversations in a sidebar, answers streamed through the Clarivex AI gateway with the memories and
// documents that informed them, and memory commands ("remember…", "forget…", "update this memory…", "what do you
// remember about…") that never change a memory without a confirmation.
export default function AiChatTab({ data }: { data: ConfigResponse | null }) {
  const [conversations, setConversations] = useState<ConversationView[]>([]);
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [current, setCurrent] = useState<ConversationView | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [temporary, setTemporary] = useState(false);
  const [draftSaveMemories, setDraftSaveMemories] = useState(true);
  const [tempOptions, setTempOptions] = useState({ useMemory: true, useKnowledge: true, systemInstructions: '', model: null as ModelRef | null });
  const [input, setInput] = useState('');
  const [files, setFiles] = useState<Pending[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState('');
  const dictation = useChatDictation(setInput, setError);
  const dictating = dictation.phase !== 'idle';
  const [editing, setEditing] = useState<{ seq: number; text: string } | null>(null);
  const [actions, setActions] = useState<{ key: string; action: MemoryAction }[]>([]);
  const [showInstructions, setShowInstructions] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadList = useCallback(async () => {
    try {
      const q = new URLSearchParams();
      if (search.trim()) q.set('q', search.trim());
      if (archived) q.set('archived', 'true');
      setConversations((await api<{ items: ConversationView[] }>(`/api/ai-management/conversations?${q}`)).items);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [search, archived]);

  useEffect(() => {
    const t = setTimeout(() => void loadList(), 250);
    return () => clearTimeout(t);
  }, [loadList]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, actions]);

  const open = async (id: string) => {
    if (streaming) return;
    try {
      const r = await api<{ conversation: ConversationView; messages: MessageView[] }>(`/api/ai-management/conversations/${id}`);
      setTemporary(false);
      setCurrent(r.conversation);
      setInstructions(r.conversation.systemInstructions);
      setMessages(r.messages.map(toChat));
      setActions([]);
      setEditing(null);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const startNew = (temp = false) => {
    if (streaming) return;
    setCurrent(null);
    setMessages([]);
    setActions([]);
    setTemporary(temp);
    setDraftSaveMemories(true);
    setInstructions('');
    setError('');
  };

  const patch = async (id: string, body: Record<string, unknown>) => {
    try {
      const r = await api<{ conversation: ConversationView }>(`/api/ai-management/conversations/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      if (current?.id === id) setCurrent(r.conversation);
      await loadList();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm('Delete this conversation and all its messages? This can’t be undone.')) return;
    try {
      await api(`/api/ai-management/conversations/${id}`, { method: 'DELETE' });
      if (current?.id === id) startNew();
      await loadList();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const policy = data ? effectivePolicy(data.config, 'chat') : 'cloudOnly';
  const allowed = permittedProviders(policy);
  const modelOptions = useMemo(() => {
    if (!data) return [];
    const local = [...new Set([data.config.global.local.defaultModel, ...Object.keys(data.catalog.knownLocalModels), ...(data.catalog.discoveredLocalModels?.allowed ?? [])])].filter((m) => !(m in data.catalog.embeddingModels));
    return [
      ...(allowed.includes('local') ? local.map((m) => ({ value: `local|${m}`, label: `Local · ${data.catalog.knownLocalModels[m]?.label ?? m}` })) : []),
      ...data.catalog.cloudModels.filter((m) => m.available && allowed.includes(m.provider)).map((m) => ({ value: `${m.provider}|${m.id}`, label: `${m.provider === 'openai' ? 'OpenAI' : 'Anthropic'} · ${m.label}` })),
    ];
  }, [data, allowed]);

  const options = current ?? tempOptions;
  const modelValue = options.model ? `${options.model.provider}|${options.model.model}` : '';
  const setModel = (v: string) => {
    const [provider, ...rest] = v.split('|');
    const model = v ? ({ provider, model: rest.join('|') } as ModelRef) : null;
    if (current) void patch(current.id, { model });
    else setTempOptions({ ...tempOptions, model });
  };
  const setOption = (k: 'useMemory' | 'useKnowledge' | 'saveMemories', v: boolean) => {
    if (current) void patch(current.id, { [k]: v });
    else if (k === 'saveMemories') setDraftSaveMemories(v);
    else setTempOptions({ ...tempOptions, [k]: v });
  };

  const addFiles = async (list: FileList | null) => {
    if (!list) return;
    const next: Pending[] = [];
    for (const file of Array.from(list).slice(0, 5 - files.length)) {
      if (!TEXT_EXTENSIONS.test(file.name) && !file.type.startsWith('text/')) {
        setError(`${file.name}: only text files can be attached here (PDFs and other documents go in the knowledge base on the Embeddings tab).`);
        continue;
      }
      if (file.size > MAX_FILE) {
        setError(`${file.name} is over 500 KB`);
        continue;
      }
      next.push({ name: file.name, type: file.type || 'text/plain', size: file.size, text: await file.text() });
    }
    setFiles([...files, ...next]);
    if (fileRef.current) fileRef.current.value = '';
  };

  const send = async (opts: { text?: string; editSeq?: number; regenerate?: boolean } = {}) => {
    const text = (opts.text ?? input).trim();
    if (dictating || streaming || (!text && !opts.regenerate)) return;
    setError('');
    let conversation = current;
    if (!temporary && !conversation) {
      try {
        conversation = (await api<{ conversation: ConversationView }>('/api/ai-management/conversations', { method: 'POST', body: JSON.stringify({ systemInstructions: instructions, model: tempOptions.model, useMemory: tempOptions.useMemory, useKnowledge: tempOptions.useKnowledge, saveMemories: draftSaveMemories }) })).conversation;
        setCurrent(conversation);
      } catch (e) {
        setError((e as Error).message);
        return;
      }
    }
    // The messages kept on screen: an edit drops everything from the edited message, a regenerate the last answer
    let base = messages;
    if (opts.editSeq) base = messages.filter((m) => m.seq !== null && m.seq < opts.editSeq!);
    if (opts.regenerate) {
      const lastUser = [...messages].reverse().findIndex((m) => m.role === 'user');
      base = lastUser >= 0 ? messages.slice(0, messages.length - lastUser) : messages;
    }
    const history = temporary ? base.filter((m) => m.status !== 'failed').map((m) => ({ role: m.role, content: m.content })) : undefined;
    const userMsg: ChatMessage | null = opts.regenerate
      ? null
      : { key: newKey(), id: null, seq: null, role: 'user', content: text, status: 'complete', attachments: files.map((f) => ({ name: f.name, size: f.size, type: f.type })), requestId: null, provider: null, model: null, execution: null, inputTokens: null, outputTokens: null, costUsd: null, durationMs: null, failover: false, context: null, createdAt: new Date().toISOString() };
    const assistantKey = newKey();
    const assistant: ChatMessage = { key: assistantKey, id: null, seq: null, role: 'assistant', content: '', status: 'complete', attachments: [], requestId: null, provider: null, model: null, execution: null, inputTokens: null, outputTokens: null, costUsd: null, durationMs: null, failover: false, context: null, createdAt: new Date().toISOString(), streaming: true };
    setMessages([...base, ...(userMsg ? [userMsg] : []), assistant]);
    setInput('');
    const attachments = files;
    setFiles([]);
    setEditing(null);
    setStreaming(true);
    const abort = new AbortController();
    abortRef.current = abort;
    const update = (fn: (m: ChatMessage) => ChatMessage) => setMessages((all) => all.map((m) => (m.key === assistantKey ? fn(m) : m)));
    try {
      const response = await fetch('/api/ai-management/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: abort.signal,
        body: JSON.stringify({
          conversationId: temporary ? null : conversation!.id,
          message: text,
          attachments,
          editSeq: opts.editSeq,
          regenerate: opts.regenerate,
          history,
          options: temporary ? { ...tempOptions, systemInstructions: instructions } : undefined,
        }),
      });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error ?? `The chat failed (${response.status})`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          const event = JSON.parse(line) as ChatEvent;
          if (event.type === 'meta' && event.userMessage && userMsg) {
            const saved = event.userMessage;
            setMessages((all) => all.map((m) => (m.key === userMsg.key ? { ...toChat(saved), key: userMsg.key } : m)));
          } else if (event.type === 'route') update((m) => ({ ...m, route: { provider: event.provider, model: event.model, execution: event.execution, failover: event.failover } }));
          else if (event.type === 'context') update((m) => ({ ...m, context: event.context }));
          else if (event.type === 'token') update((m) => ({ ...m, content: m.content + event.text }));
          else if (event.type === 'memoryAction') setActions((a) => [...a, { key: assistantKey, action: event.action }]);
          else if (event.type === 'done') update((m) => ({ ...m, ...event.message, key: assistantKey, streaming: false, route: m.route }));
          else if (event.type === 'error') {
            if (event.category !== 'canceled') setError(event.message);
            update((m) => ({ ...m, ...(event.assistant ?? {}), key: assistantKey, content: event.partial || m.content, status: event.category === 'canceled' ? 'stopped' : 'failed', streaming: false }));
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
      update((m) => ({ ...m, status: m.content ? 'stopped' : 'failed', streaming: false }));
    } finally {
      setStreaming(false);
      abortRef.current = null;
      setMessages((all) => all.filter((m) => !(m.key === assistantKey && !m.content && m.status === 'failed' && !m.streaming)));
      if (!temporary) void loadList();
    }
  };

  const copy = (m: ChatMessage) => {
    void navigator.clipboard.writeText(m.content).then(() => {
      setCopied(m.key);
      setTimeout(() => setCopied(null), 1500);
    });
  };

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');

  return (
    <div className="grid gap-4 lg:grid-cols-[280px_1fr] h-[calc(100vh-15rem)] min-h-[600px]">
      <aside className="bg-white rounded-xl border border-slate-200 flex flex-col min-h-0">
        <div className="p-3 space-y-2 border-b border-slate-100">
          <div className="flex gap-2">
            <button className={`${buttonClass} flex-1`} onClick={() => startNew(false)} disabled={streaming}><Plus className="w-4 h-4" /> New chat</button>
            <button className={secondaryButtonClass} onClick={() => startNew(true)} disabled={streaming} title="Temporary chat: not saved, no new memories">Temp</button>
          </div>
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
            <input className={`${inputClass} pl-8`} placeholder="Search conversations" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" className="accent-powder-600" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived
          </label>
        </div>
        <ul className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {conversations.map((c) => (
            <li key={c.id} className={`group rounded-lg ${current?.id === c.id ? 'bg-powder-50 border border-powder-200' : 'hover:bg-slate-50 border border-transparent'}`}>
              {renaming === c.id ? (
                <form className="p-2" onSubmit={(e) => { e.preventDefault(); const v = new FormData(e.currentTarget).get('title'); if (typeof v === 'string' && v.trim()) void patch(c.id, { title: v }); setRenaming(null); }}>
                  <input name="title" autoFocus defaultValue={c.title} className={`${inputClass} !py-1 text-xs`} onBlur={() => setRenaming(null)} />
                </form>
              ) : (
                <div className="flex items-center gap-1 px-2 py-1.5">
                  <button className="flex-1 text-left min-w-0" onClick={() => open(c.id)}>
                    <span className="block text-sm text-dark-blue truncate">{c.title}</span>
                    <span className="block text-[11px] text-slate-500">{timeAgo(c.updatedAt)}</span>
                  </button>
                  <span className="hidden group-hover:flex items-center gap-0.5 text-slate-400">
                    <button className="p-1 hover:text-powder-700" title="Rename" onClick={() => setRenaming(c.id)}><Pencil className="w-3.5 h-3.5" /></button>
                    <button className="p-1 hover:text-powder-700" title={c.archived ? 'Unarchive' : 'Archive'} onClick={() => patch(c.id, { archived: !c.archived })}>{c.archived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}</button>
                    <a className="p-1 hover:text-powder-700" title="Export Markdown" href={`/api/ai-management/conversations/${c.id}/export`}><Download className="w-3.5 h-3.5" /></a>
                    <button className="p-1 hover:text-red-600" title="Delete" onClick={() => remove(c.id)}><Trash2 className="w-3.5 h-3.5" /></button>
                  </span>
                </div>
              )}
            </li>
          ))}
          {conversations.length === 0 && <li className="text-xs text-slate-500 p-3">{search ? 'No matches.' : archived ? 'No archived conversations.' : 'No conversations yet.'}</li>}
        </ul>
      </aside>

      <section className="bg-white rounded-xl border border-slate-200 flex flex-col min-h-0">
        <header className="px-4 py-3 border-b border-slate-100 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex items-center gap-2">
              <h2 className="font-semibold text-dark-blue truncate">{temporary ? 'Temporary chat' : (current?.title ?? 'New conversation')}</h2>
              {temporary && <Badge tone="violet">not saved</Badge>}
              {current && (
                <span className="flex items-center gap-1">
                  <a className="text-slate-400 hover:text-powder-700 p-1" title="Export Markdown" href={`/api/ai-management/conversations/${current.id}/export`}><Download className="w-4 h-4" /></a>
                  <a className="text-[11px] text-slate-400 hover:text-powder-700" href={`/api/ai-management/conversations/${current.id}/export?format=json`}>JSON</a>
                </span>
              )}
            </div>
            <select className={`${selectClass} !w-auto max-w-[280px] !py-1.5 text-xs`} value={modelValue} onChange={(e) => setModel(e.target.value)} disabled={streaming} aria-label="Model">
              <option value="">Default routing ({policy === 'preferLocal' ? 'local first' : policy === 'localOnly' ? 'local only' : 'cloud'})</option>
              {modelOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <Toggle checked={options.useMemory} onChange={(v) => setOption('useMemory', v)} label={<span className="text-xs">Use persistent memory</span>} />
            <Toggle checked={!temporary && (current?.saveMemories ?? draftSaveMemories)} disabled={temporary} onChange={(v) => setOption('saveMemories', v)} label={<span className="text-xs">Save new memories</span>} />
            <Toggle checked={options.useKnowledge} onChange={(v) => setOption('useKnowledge', v)} label={<span className="text-xs">Use document knowledge</span>} />
            <Toggle checked={temporary} disabled={streaming || messages.length > 0} onChange={(v) => startNew(v)} label={<span className="text-xs">Temporary chat</span>} />
            <button className="text-xs text-slate-500 hover:text-powder-700 inline-flex items-center gap-1" onClick={() => setShowInstructions(!showInstructions)}>
              {showInstructions ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />} System instructions{instructions ? ' (set)' : ''}
            </button>
          </div>
          {showInstructions && (
            <textarea
              className={`${inputClass} text-xs`}
              rows={3}
              maxLength={8000}
              placeholder="Instructions for this conversation, e.g. “Answer as a senior TypeScript reviewer.”"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              onBlur={() => current && instructions !== current.systemInstructions && void patch(current.id, { systemInstructions: instructions })}
            />
          )}
          {temporary && <p className="text-[11px] text-slate-500">Temporary chat: no conversation is saved and no memories are created. The activity log still records operational metadata (model, tokens, timing; never the text).</p>}
          {!temporary && current && !current.saveMemories && <p className="text-[11px] text-slate-500">New memories are saved only on request (“Remember that…”). Turn on Save new memories to queue each turn for extraction.</p>}
        </header>

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
          {messages.length === 0 && (
            <div className="text-center text-sm text-slate-500 py-16 space-y-2">
              <p className="text-base text-dark-blue font-medium">Ask anything.</p>
              <p>Try “Remember that…”, “What do you remember about this project?”, “Update this memory…” or “Forget…”.</p>
            </div>
          )}
          {messages.map((m) =>
            m.role === 'user' ? (
              <div key={m.key} className="flex justify-end group">
                <div className="max-w-[85%] space-y-1">
                  {editing && editing.seq === m.seq ? (
                    <div className="space-y-2">
                      <textarea className={inputClass} rows={3} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
                      <div className="flex justify-end gap-2">
                        <button className={secondaryButtonClass} onClick={() => setEditing(null)}><X className="w-4 h-4" /> Cancel</button>
                        <button className={buttonClass} disabled={!editing.text.trim()} onClick={() => send({ text: editing.text, editSeq: editing.seq })}><Send className="w-4 h-4" /> Resubmit</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="rounded-2xl rounded-br-md bg-powder-600 text-white px-4 py-2.5 text-sm whitespace-pre-wrap break-words">{m.content.split('\n\nAttached file "')[0]}</div>
                      {m.attachments.length > 0 && <div className="flex flex-wrap justify-end gap-1">{m.attachments.map((a) => <Badge key={a.name}><Paperclip className="w-3 h-3 mr-1" />{a.name}</Badge>)}</div>}
                      {!temporary && m.seq !== null && !streaming && (
                        <div className="flex justify-end opacity-0 group-hover:opacity-100 transition-opacity">
                          <button className="text-[11px] text-slate-500 hover:text-powder-700 inline-flex items-center gap-1" onClick={() => setEditing({ seq: m.seq!, text: m.content.split('\n\nAttached file "')[0] })}><Pencil className="w-3 h-3" /> Edit</button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div key={m.key} className="space-y-2">
                <div className="max-w-none">
                  {m.content ? <ChatMarkdown text={m.content} /> : m.streaming ? <span className="inline-flex gap-1 text-slate-400 text-sm">{m.route ? `Answering on ${m.route.execution === 'local' ? 'the Mac' : 'the cloud'}…` : 'Thinking…'}</span> : null}
                  {m.streaming && m.content && <span className="inline-block w-2 h-4 bg-powder-500 animate-pulse align-middle ml-0.5" />}
                </div>
                {m.status !== 'complete' && !m.streaming && <Badge tone={m.status === 'stopped' ? 'slate' : 'red'}>{m.status === 'stopped' ? 'Stopped' : 'Failed'}</Badge>}
                {actions.filter((a) => a.key === m.key).map((a, i) => (
                  <MemoryActionCard key={i} action={a.action} onDone={(text) => { setActions((all) => all.filter((x) => x !== a)); setMessages((all) => [...all, { ...m, key: newKey(), content: `_${text}_`, route: undefined, provider: null, context: null }]); }} />
                ))}
                <MessageMeta m={m} />
                {m.context && <ContextPanel context={m.context} />}
                {!m.streaming && m.content && (
                  <div className="flex gap-3 text-[11px] text-slate-500">
                    <button className="inline-flex items-center gap-1 hover:text-powder-700" onClick={() => copy(m)}>{copied === m.key ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} Copy</button>
                    {m === lastAssistant && !streaming && <button className="inline-flex items-center gap-1 hover:text-powder-700" onClick={() => send({ regenerate: true })}><RefreshCw className="w-3 h-3" /> Regenerate</button>}
                  </div>
                )}
              </div>
            )
          )}
          <div ref={bottomRef} />
        </div>

        <footer className="border-t border-slate-100 p-3 space-y-2">
          {error && <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-2 py-1.5 flex justify-between gap-2"><span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss"><X className="w-3.5 h-3.5" /></button></p>}
          {files.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {files.map((f) => (
                <span key={f.name} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs">
                  <Paperclip className="w-3 h-3" />{f.name}
                  <button aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((x) => x !== f))}><X className="w-3 h-3" /></button>
                </span>
              ))}
            </div>
          )}
          <div role="status" className="text-xs text-powder-700 empty:hidden">{dictation.phase === 'listening' ? 'Listening...' : ''}</div>
          <div className="flex items-end gap-2">
            <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => void addFiles(e.target.files)} />
            <button className={secondaryButtonClass} title="Attach text files" onClick={() => fileRef.current?.click()} disabled={streaming || files.length >= 5}><Paperclip className="w-4 h-4" /></button>
            <textarea
              className={`${inputClass} resize-none`}
              rows={Math.min(8, Math.max(1, input.split('\n').length))}
              placeholder="Message Clarivex AI (Enter to send, Shift+Enter for a new line)"
              readOnly={dictating}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button
              type="button"
              className={dictating ? dangerButtonClass : secondaryButtonClass}
              disabled={streaming || dictation.phase === 'finishing'}
              aria-label={dictating ? 'Stop dictation' : 'Start dictation'}
              title={dictating ? 'Stop dictation' : 'Dictate with ElevenLabs'}
              onClick={() => dictating ? dictation.stop() : void dictation.start(input)}
            >
              {dictation.phase === 'finishing' ? <LoaderCircle className="w-4 h-4 animate-spin" /> : dictating ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
            {streaming ? (
              <button className={dangerButtonClass} onClick={() => abortRef.current?.abort()}><Square className="w-4 h-4" /> Stop</button>
            ) : (
              <button className={buttonClass} onClick={() => void send()} disabled={dictating || !input.trim()}><Send className="w-4 h-4" /> Send</button>
            )}
          </div>
        </footer>
      </section>
    </div>
  );
}
