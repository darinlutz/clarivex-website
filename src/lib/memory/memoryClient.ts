// Clarivex's client of the Clarivex Memory Service, which RacingCoach hosts (RacingCoach's docs/AI_MEMORY_API.md):
// PostgreSQL there is the one authoritative memory store, so the same personal memory serves both sites and nothing is
// duplicated here. Clarivex is an API client with its own key (MEMORY_API_KEY, a cmk_ key made in RacingCoach's Memory
// Manager > System Settings for application "clarivex"), whose scopes and namespace grants RacingCoach enforces on
// every request: read, write, extract and feedback, on the owner's shared namespaces only. A key can never reach
// customers' own spaces (users/...): RacingCoach refuses it (ownership, not grants, decides), and this client never
// sends a users/ namespace either. The key stays on this server.

export class MemoryApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'MemoryApiError';
  }
}

export type Memory = {
  id: string;
  namespaceId: string;
  namespacePath: string;
  categoryId: string;
  categoryKey: string;
  categoryName: string;
  categoryColor: string;
  title: string;
  content: string;
  sourceEmail: string | null;
  summary: string | null;
  importance: number;
  confidence: number;
  sourceApplication: string;
  sourceType: string;
  isPinned: boolean;
  isLocked: boolean;
  isActive: boolean;
  isSensitive: boolean;
  status: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string | null;
  expiresAt: string | null;
  accessCount: number;
};

export type RetrievedMemory = { id: string; title: string; content: string; category: string; namespace: string; score: number; rank: number };

const DEFAULT_URL = 'https://racingcoach.app/api/memory/v1';

function baseUrl(): string | null {
  const raw = process.env.MEMORY_API_URL?.trim() || DEFAULT_URL;
  try {
    const url = new URL(raw);
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local && process.env.NODE_ENV !== 'production')) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

const apiKey = () => {
  const key = process.env.MEMORY_API_KEY?.trim();
  return key && /^cmk_[A-Za-z0-9_-]{20,64}$/.test(key) ? key : null;
};

export function memorySetup() {
  return { url: baseUrl(), keySet: apiKey() !== null };
}

export const memoryConfigured = () => baseUrl() !== null && apiKey() !== null;

const NEVER = /^users(\/|$)/;

async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, options: { body?: unknown; query?: Record<string, string | number | boolean | string[] | undefined>; requestId?: string; timeoutMs?: number; idempotencyKey?: string } = {}): Promise<T> {
  const base = baseUrl();
  const key = apiKey();
  if (!base || !key) throw new MemoryApiError(503, 'notConfigured', 'The Memory Service is not configured (MEMORY_API_URL, MEMORY_API_KEY)');
  const url = new URL(`${base}${path}`);
  for (const [k, v] of Object.entries(options.query ?? {})) {
    if (v === undefined || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
    else url.searchParams.set(k, String(v));
  }
  const headers: Record<string, string> = { authorization: `Bearer ${key}`, accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.requestId && /^[A-Za-z0-9._:-]{8,100}$/.test(options.requestId)) headers['x-request-id'] = options.requestId;
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      redirect: 'error',
      cache: 'no-store',
    });
  } catch (error) {
    throw new MemoryApiError(503, 'unreachable', `The Memory Service is unreachable: ${(error as Error).message}`);
  }
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!response.ok) {
    const e = (json as { error?: { code?: string; message?: string } } | null)?.error;
    throw new MemoryApiError(response.status, e?.code ?? `http${response.status}`, e?.message ?? `The Memory Service answered HTTP ${response.status}`);
  }
  return json as T;
}

const safeNamespaces = (list: string[] | undefined) => list?.filter((n) => !NEVER.test(n));

export const memoryApi = {
  health: () => call<{ ok: boolean; enabled: boolean; postgres: boolean; pgvector: string | null; embeddingModel: string; ollama: { circuitOpen: boolean; lastOkAt: string | null }; caller: { kind: string; client: string } }>('GET', '/health', { timeoutMs: 6_000 }),
  namespaces: () => call<{ namespaces: { id: string; path: string; kind: string }[] }>('GET', '/namespaces'),
  categories: () => call<{ categories: { id: string; key: string; name: string; color?: string }[] }>('GET', '/categories'),
  list: (q: { q?: string; namespace?: string[]; category?: string[]; sort?: string; direction?: 'asc' | 'desc'; limit?: number; offset?: number; createdFrom?: string; pinned?: boolean }) =>
    call<{ items: Memory[]; total: number }>('GET', '/memories', { query: { ...q, namespace: safeNamespaces(q.namespace)?.join(',') || undefined, category: q.category?.join(',') || undefined } }),
  get: (id: string) => call<{ memory: Memory; feedback: { rating: string; n: number }[]; retrievals: { at: string; client: string; mode: string }[] }>('GET', `/memories/${encodeURIComponent(id)}`),
  history: (id: string) => call<{ history?: unknown[]; versions?: unknown[] }>('GET', `/memories/${encodeURIComponent(id)}/history`),
  create: (body: { sourceEmail: string; content: string; title?: string; namespace: string; category?: string; importance?: number; isPinned?: boolean; expiresAt?: string | null; sourceConversationId?: string; sourceMessageId?: string; sourceModel?: string }, requestId?: string) => {
    if (NEVER.test(body.namespace)) throw new MemoryApiError(403, 'namespaceNotAllowed', 'Customer namespaces are never written from Clarivex');
    return call<{ memory: Memory; duplicate?: boolean }>('POST', '/memories', { body, requestId });
  },
  update: (id: string, patch: { content?: string; title?: string; importance?: number; isPinned?: boolean; categoryId?: string; expiresAt?: string | null; expectedVersion: number; reason?: string }) =>
    call<{ memory: Memory }>('PATCH', `/memories/${encodeURIComponent(id)}`, { body: patch }),
  remove: (id: string, permanent: boolean, reason: string) => call<unknown>('DELETE', `/memories/${encodeURIComponent(id)}`, { query: { permanent, reason: reason.slice(0, 200) } }),
  search: (body: { query: string; mode: 'keyword' | 'semantic' | 'hybrid'; namespaces?: string[]; limit?: number }) =>
    call<{ mode: string; degraded: string | null; total: number; results: { id: string; score: number | null; semantic?: number; keyword?: number; memory: Memory | null }[] }>('POST', '/search', {
      body: { ...body, namespaces: safeNamespaces(body.namespaces) },
    }),
  retrieve: (body: { query: string; namespaces?: string[]; model?: string }, requestId?: string, timeoutMs = 4_000) =>
    call<{ context: string; memories: RetrievedMemory[]; tokens: number; mode: string; degraded: string | null; accessLogId: number | null }>('POST', '/retrieve', {
      body: { ...body, namespaces: safeNamespaces(body.namespaces), includeChildren: true },
      requestId,
      timeoutMs,
    }),
  extract: (body: { sourceEmail: string; messages: { role: 'user' | 'assistant'; content: string }[]; namespace: string; conversationId: string; messageId: string; model?: string }) => {
    if (NEVER.test(body.namespace)) throw new MemoryApiError(403, 'namespaceNotAllowed', 'Customer namespaces are never written from Clarivex');
    return call<{ jobId: string; duplicate: boolean }>('POST', '/extract', { body: { ...body, trigger: 'clarivex-chat' }, idempotencyKey: `clarivex:${body.conversationId}:${body.messageId}`.slice(0, 120) });
  },
  feedback: (memoryId: string, rating: 'helpful' | 'notHelpful', accessLogId?: number | null) => call<unknown>('POST', '/feedback', { body: { memoryId, rating, accessLogId: accessLogId ?? undefined } }),
};
