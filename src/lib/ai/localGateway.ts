import { localModelInfo } from './catalog';
import type { AiConfig } from './config';
import { validGatewayUrl } from './config';
import { circuitAfter, circuitAllows, closedCircuit, type CircuitState, type LocalHealth } from './routing';
import { CLIENT_ID_PATTERN, secretUsable, signRequest } from './signing';

// Clarivex's side of the owner's Mac AI gateway (RacingCoach's local-ai/gateway.ts, behind Cloudflare Tunnel and
// Access; docs/ai-management.md). Every request carries the clarivex-render Cloudflare Access service token (checked by
// Cloudflare before anything reaches the Mac) and an HMAC signature as the named client "clarivex" (checked by the
// gateway). Both secrets stay on this server: nothing here reaches a browser or a log.
//
// RacingCoach learns the Mac's state from its heartbeats; the Mac sends those to RacingCoach only, so Clarivex checks
// the gateway's /health itself, at most once per health check interval (and at once after a failure is seen), and
// keeps the answer, the circuit breaker and the requests in flight here, on globalThis so development reloads keep it.

export class GatewayError extends Error {
  constructor(
    public status: number | null,
    public type: string | null,
    message: string
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

type State = {
  health: LocalHealth | null;
  checking: Promise<LocalHealth> | null;
  circuit: CircuitState;
  inFlight: number;
  lastSuccessAt: number | null;
  lastSuccessModel: string | null;
};

const KEY = Symbol.for('clarivex.ai.localGateway');
const g = globalThis as unknown as { [KEY]?: State };
const state = (): State => (g[KEY] ??= { health: null, checking: null, circuit: closedCircuit(), inFlight: 0, lastSuccessAt: null, lastSuccessModel: null });

const production = () => process.env.NODE_ENV === 'production';

export function gatewayUrl(config: AiConfig): string | null {
  return validGatewayUrl(config.global.local.endpoint || process.env.LOCAL_AI_GATEWAY_URL || '', production());
}

const clientId = () => {
  const id = process.env.LOCAL_AI_CLIENT_ID?.trim() || 'clarivex';
  return CLIENT_ID_PATTERN.test(id) ? id : 'clarivex';
};
const clientSecret = () => {
  const secret = process.env.LOCAL_AI_CLIENT_SECRET;
  return secretUsable(secret) ? secret : null;
};

function accessHeaders(): Record<string, string> {
  const id = process.env.LOCAL_AI_CF_ACCESS_CLIENT_ID;
  const secret = process.env.LOCAL_AI_CF_ACCESS_CLIENT_SECRET;
  return id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : {};
}

// What's set up, for the Overview and Model Configuration tabs (never the values)
export function localSetup(config: AiConfig) {
  const url = gatewayUrl(config);
  return {
    gatewayUrl: url,
    endpointSource: config.global.local.endpoint ? 'settings' : process.env.LOCAL_AI_GATEWAY_URL ? 'environment' : 'none',
    clientId: clientId(),
    clientSecretSet: clientSecret() !== null,
    accessTokenSet: Object.keys(accessHeaders()).length === 2,
    direct: url ? /^http:\/\/(127\.0\.0\.1|localhost)/.test(url) : false,
  };
}

async function signedFetch(url: string, init: { method: 'GET' | 'POST' | 'DELETE'; body?: string; signal?: AbortSignal }): Promise<Response> {
  const secret = clientSecret();
  if (!secret) throw new GatewayError(null, 'unconfigured', 'LOCAL_AI_CLIENT_SECRET is not set (at least 32 characters)');
  const u = new URL(url);
  const headers = new Headers({ ...accessHeaders(), ...signRequest(secret, 'inference', { method: init.method, path: u.pathname, body: init.body ?? '' }, Date.now(), undefined, clientId()) });
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  // redirect 'manual': Cloudflare Access answers a missing or wrong service token with a redirect to its login page
  return fetch(u, { method: init.method, body: init.body, headers, signal: init.signal, redirect: 'manual', cache: 'no-store' });
}

export async function imageFetch(config: AiConfig, path: string, method: 'GET' | 'POST' | 'DELETE', body?: string) {
  const origin = gatewayUrl(config);
  if (!origin || !clientSecret()) throw new GatewayError(503, 'imageUnconfigured', 'Configure the local AI gateway and Clarivex client secret.');
  try {
    return await signedFetch(`${origin}/v1/images/${path}`, { method, body, signal: AbortSignal.timeout(method === 'POST' ? 30000 : 12000) });
  } catch {
    throw new GatewayError(503, 'imageOffline', 'Cannot reach the Mac image service. Check the Mac and its tunnel.');
  }
}

const emptyHealth = (problem: LocalHealth['problem'], latencyMs: number | null = null): LocalHealth => ({
  checkedAt: Date.now(),
  ok: false,
  problem,
  latencyMs,
  serverId: null,
  agentVersion: null,
  allowedModels: [],
  installedModels: [],
  loadedModels: [],
  activeRequests: 0,
  maxConcurrency: 1,
});

async function runHealthCheck(config: AiConfig): Promise<LocalHealth> {
  const url = gatewayUrl(config);
  if (!url || !clientSecret()) return emptyHealth('unconfigured');
  const started = performance.now();
  let response: Response;
  try {
    response = await signedFetch(`${url}/health`, { method: 'GET', signal: AbortSignal.timeout(config.global.local.connectTimeoutMs) });
  } catch {
    return emptyHealth('unreachable', Math.round(performance.now() - started));
  }
  const latencyMs = Math.round(performance.now() - started);
  const text = await response.text().catch(() => '');
  if (response.status >= 300 && response.status < 400) return emptyHealth('accessDenied', latencyMs);
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = null;
  }
  // Cloudflare's own pages aren't JSON: 403 is Access refusing the service token, 5xx (502/530/1033) the tunnel down
  if (!body) return emptyHealth(response.status === 403 ? 'accessDenied' : response.status >= 500 ? 'unreachable' : 'badResponse', latencyMs);
  if (response.status === 401) return emptyHealth('unauthorized', latencyMs);
  if (!response.ok) return emptyHealth('badResponse', latencyMs);
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 100) : []);
  const runtimeOk = body.runtime === 'ok';
  const development = body.developmentMode === true;
  return {
    checkedAt: Date.now(),
    ok: runtimeOk && !development,
    problem: !runtimeOk ? 'runtimeDown' : development ? 'notAccepting' : null,
    latencyMs,
    serverId: typeof body.serverId === 'string' ? body.serverId.slice(0, 60) : null,
    agentVersion: typeof body.agentVersion === 'string' ? body.agentVersion.slice(0, 20) : null,
    allowedModels: [...list(body.allowedModels), ...list(body.embeddingModels)],
    installedModels: list(body.installedModels),
    loadedModels: list(body.loadedModels),
    activeRequests: Number(body.activeRequests) || 0,
    maxConcurrency: Math.max(1, Number(body.maxConcurrency) || 1),
  };
}

// The gateway's health, re-checked when older than the interval (or always with force). One check at a time.
export async function localHealth(config: AiConfig, options: { force?: boolean } = {}): Promise<LocalHealth> {
  const s = state();
  const fresh = s.health && Date.now() - s.health.checkedAt < config.global.local.healthCheckIntervalMs;
  if (!options.force && fresh) return s.health!;
  if (!s.checking) {
    s.checking = runHealthCheck(config)
      .then((h) => {
        if (s.health?.ok !== h.ok) console.warn(`Local AI gateway: ${h.ok ? 'available' : `unavailable (${h.problem})`}`);
        s.health = h;
        return h;
      })
      .finally(() => {
        s.checking = null;
      });
  }
  return s.checking;
}

export const cachedLocalHealth = () => state().health;

export function localRuntime() {
  const s = state();
  return { circuit: s.circuit, inFlight: s.inFlight, lastSuccessAt: s.lastSuccessAt, lastSuccessModel: s.lastSuccessModel };
}

export function circuitAllowsNow(config: AiConfig): boolean {
  return circuitAllows(state().circuit, Date.now(), config.global.local.circuitOpenMs).allowed;
}

// Takes a slot and, for a half-open circuit, its one trial. Synchronous, so two calls can't take the same trial.
export function acquireLocal(config: AiConfig): boolean {
  const s = state();
  const c = circuitAllows(s.circuit, Date.now(), config.global.local.circuitOpenMs);
  if (!c.allowed) return false;
  s.circuit = c.next;
  s.inFlight += 1;
  return true;
}

export function releaseLocal(config: AiConfig, outcome: 'ok' | 'failed' | 'canceled', model?: string) {
  const s = state();
  s.inFlight = Math.max(0, s.inFlight - 1);
  if (outcome === 'canceled') {
    if (s.circuit.status === 'halfOpen') s.circuit = { ...s.circuit, trialInFlight: false };
    return;
  }
  const before = s.circuit.status;
  s.circuit = circuitAfter(s.circuit, outcome === 'ok', Date.now(), config.global.local.circuitFailures);
  if (before !== s.circuit.status) console.warn(`Local AI circuit ${before} -> ${s.circuit.status}`);
  if (outcome === 'ok') {
    s.lastSuccessAt = Date.now();
    s.lastSuccessModel = model ?? null;
  } else if (s.health) {
    // A failure makes the next call check health again rather than trust a stale "ok"
    s.health = { ...s.health, checkedAt: 0 };
  }
}

export function resetCircuit() {
  state().circuit = closedCircuit();
}

export type LocalMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export type LocalAnswer = { text: string; model: string; inputTokens: number | null; outputTokens: number | null };

async function gatewayJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (response.status >= 300 && response.status < 400) throw new GatewayError(403, 'accessDenied', 'Cloudflare Access refused the service token');
  if (!body) throw new GatewayError(response.status, null, `The gateway answered HTTP ${response.status} without JSON`);
  if (!response.ok) {
    const error = (body.error ?? {}) as { type?: string; message?: string };
    throw new GatewayError(response.status, error.type ?? null, error.message ?? `HTTP ${response.status}`);
  }
  return body;
}

// One non-streaming chat completion on the Mac (the gateway refuses streaming, so the answer arrives whole)
export async function localChat(
  config: AiConfig,
  input: { model: string; messages: LocalMessage[]; temperature: number; maxTokens: number; timeoutMs: number; signal?: AbortSignal }
): Promise<LocalAnswer> {
  const url = gatewayUrl(config);
  if (!url) throw new GatewayError(null, 'unconfigured', 'No local AI gateway URL');
  const body = JSON.stringify({
    model: input.model,
    messages: input.messages,
    temperature: input.temperature,
    max_tokens: input.maxTokens,
    stream: false,
    ...localModelInfo(input.model).requestExtras,
  });
  const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)]) : AbortSignal.timeout(input.timeoutMs);
  const response = await signedFetch(`${url}/v1/chat/completions`, { method: 'POST', body, signal });
  const json = await gatewayJson(response);
  const choice = ((json.choices as { message?: { content?: unknown } }[] | undefined) ?? [])[0];
  const text = typeof choice?.message?.content === 'string' ? choice.message.content : '';
  if (!text.trim()) throw new GatewayError(502, 'invalidOutput', 'The local model returned an empty answer');
  const usage = (json.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
  return { text, model: typeof json.model === 'string' ? json.model : input.model, inputTokens: usage.prompt_tokens ?? null, outputTokens: usage.completion_tokens ?? null };
}

export async function localEmbed(config: AiConfig, model: string, inputs: string[], signal?: AbortSignal): Promise<{ vectors: number[][]; tokens: number | null }> {
  const url = gatewayUrl(config);
  if (!url) throw new GatewayError(null, 'unconfigured', 'No local AI gateway URL');
  const vectors: number[][] = [];
  let tokens: number | null = null;
  for (let i = 0; i < inputs.length; i += 32) {
    const response = await signedFetch(`${url}/v1/embeddings`, {
      method: 'POST',
      body: JSON.stringify({ model, input: inputs.slice(i, i + 32) }),
      signal: signal ?? AbortSignal.timeout(60_000),
    });
    const json = await gatewayJson(response);
    const data = (json.data as { embedding: number[]; index: number }[] | undefined) ?? [];
    vectors.push(...[...data].sort((a, b) => a.index - b.index).map((d) => d.embedding));
    const used = (json.usage as { prompt_tokens?: number } | undefined)?.prompt_tokens;
    if (typeof used === 'number') tokens = (tokens ?? 0) + used;
  }
  if (vectors.length !== inputs.length) throw new GatewayError(502, 'invalidOutput', 'The gateway returned the wrong number of embeddings');
  return { vectors, tokens };
}
