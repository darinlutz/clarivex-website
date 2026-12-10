// Where one AI call goes (docs/ai-management.md). Pure, with the clock passed in, so `node --test` covers every case;
// the gateway (src/lib/ai/gateway.ts) keeps the live state. The circuit breaker and local availability rules are
// RacingCoach's (src/lib/localAi/routing.ts there); the policies and per-feature models are new here.
//
//   inherit      the global execution mode: Local is preferLocal, Cloud is cloudOnly
//   preferLocal  the local model first; on an eligible failure the cloud fallback, if automatic fallback is on
//   localOnly    the local model or nothing: never a cloud provider, whatever else is set
//   cloudOnly    the cloud model; on an eligible failure its fallback, if automatic fallback is on

import { contextTokensOf, isCloudProvider, type Provider } from './catalog.ts';
import type { AiConfig, ModelRef, ReasoningEffort, RoutingPolicy } from './config.ts';
import { AI_FEATURES, type AiFeature } from './features.ts';

export type EffectivePolicy = Exclude<RoutingPolicy, 'inherit'>;

export type Target = { provider: Provider; model: string; role: 'primary' | 'fallback' };

export type CallSettings = {
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  localTimeoutMs: number;
  reasoningEffort: ReasoningEffort;
  streaming: boolean;
  maxRetries: number;
  memoryRetrieval: boolean;
  embeddingRetrieval: boolean;
};

export type RoutePlan =
  | { ok: true; policy: EffectivePolicy; targets: Target[]; settings: CallSettings }
  | { ok: false; reason: 'featureDisabled' | 'modelNotPermitted' | 'noTarget' };

export function effectivePolicy(config: AiConfig, feature: AiFeature): EffectivePolicy {
  const f = config.features[feature];
  const policy = f.inherit ? 'inherit' : f.policy;
  if (policy !== 'inherit') return policy;
  return config.global.executionMode === 'local' ? 'preferLocal' : 'cloudOnly';
}

// The providers a conversation's model choice may use under a policy
export function permittedProviders(policy: EffectivePolicy): Provider[] {
  if (policy === 'localOnly') return ['local'];
  if (policy === 'cloudOnly') return ['openai', 'anthropic'];
  return ['local', 'openai', 'anthropic'];
}

const same = (a: ModelRef | null, b: ModelRef | null) => !!a && !!b && a.provider === b.provider && a.model === b.model;

// The ordered targets for one call of a feature. `override` is a conversation's own model choice, checked against
// the policy (a Local Only feature can never be pointed at a cloud model).
export function planRoute(config: AiConfig, feature: AiFeature, override: ModelRef | null = null): RoutePlan {
  const f = config.features[feature];
  if (!f.enabled) return { ok: false, reason: 'featureDisabled' };
  const policy = effectivePolicy(config, feature);
  const g = config.global;
  const custom = !f.inherit;
  if (override && !permittedProviders(policy).includes(override.provider)) return { ok: false, reason: 'modelNotPermitted' };

  const localModel = (override?.provider === 'local' ? override.model : null) ?? (custom && f.primary?.provider === 'local' ? f.primary.model : null) ?? g.local.defaultModel;
  const cloudPrimary: ModelRef =
    (override && isCloudProvider(override.provider) ? override : null) ?? (custom && f.primary && isCloudProvider(f.primary.provider) ? f.primary : null) ?? g.cloud.defaultModel;
  const cloudFallback: ModelRef | null = (custom && f.fallback && isCloudProvider(f.fallback.provider) ? f.fallback : null) ?? g.cloud.fallbackModel;

  const targets: Target[] = [];
  if (policy === 'localOnly') {
    targets.push({ provider: 'local', model: localModel, role: 'primary' });
  } else if (policy === 'preferLocal') {
    // A conversation pinned to a cloud model under preferLocal goes straight to it
    if (override && isCloudProvider(override.provider)) targets.push({ ...override, role: 'primary' });
    else targets.push({ provider: 'local', model: localModel, role: 'primary' });
    if (g.fallbackEnabled) {
      const fb = override && isCloudProvider(override.provider) ? cloudFallback : (cloudFallback ?? cloudPrimary);
      if (fb && !targets.some((t) => same(t, fb))) targets.push({ ...fb, role: 'fallback' });
    }
  } else {
    targets.push({ ...cloudPrimary, role: 'primary' });
    if (g.fallbackEnabled && cloudFallback && !same(cloudPrimary, cloudFallback)) targets.push({ ...cloudFallback, role: 'fallback' });
  }
  if (!targets.length) return { ok: false, reason: 'noTarget' };

  const def = AI_FEATURES[feature];
  const timeoutMs = (custom ? f.timeoutMs : null) ?? def.defaultTimeoutMs;
  return {
    ok: true,
    policy,
    targets,
    settings: {
      temperature: (custom ? f.temperature : null) ?? (f.inherit ? g.cloud.temperature : def.defaultTemperature),
      maxOutputTokens: (custom ? f.maxOutputTokens : null) ?? (f.inherit ? g.cloud.maxOutputTokens : def.defaultMaxOutputTokens),
      timeoutMs,
      localTimeoutMs: Math.min(timeoutMs, g.local.requestTimeoutMs),
      reasoningEffort: g.cloud.reasoningEffort,
      streaming: g.cloud.streaming,
      maxRetries: g.cloud.maxRetries,
      memoryRetrieval: f.memoryRetrieval,
      embeddingRetrieval: f.embeddingRetrieval,
    },
  };
}

// ---- Local availability (the gateway's /health, checked every healthCheckIntervalMs) ----

export type LocalHealth = {
  checkedAt: number;
  ok: boolean;
  // Why it isn't, when it isn't: unconfigured, network/tunnel trouble, Cloudflare Access refusing us, the gateway
  // refusing our signature, Ollama down, or the Mac's development switch
  problem: 'unconfigured' | 'unreachable' | 'accessDenied' | 'unauthorized' | 'runtimeDown' | 'notAccepting' | 'badResponse' | null;
  latencyMs: number | null;
  serverId: string | null;
  agentVersion: string | null;
  allowedModels: string[];
  installedModels: string[];
  loadedModels: string[];
  activeRequests: number;
  maxConcurrency: number;
};

export type CircuitState = { status: 'closed' | 'open' | 'halfOpen'; failures: number; openedAt: number | null; trialInFlight: boolean };
export const closedCircuit = (): CircuitState => ({ status: 'closed', failures: 0, openedAt: null, trialInFlight: false });

export function circuitAllows(state: CircuitState, now: number, openMs: number): { allowed: boolean; next: CircuitState } {
  if (state.status === 'closed') return { allowed: true, next: state };
  if (state.status === 'open') {
    if (state.openedAt !== null && now - state.openedAt >= openMs) return { allowed: true, next: { ...state, status: 'halfOpen', trialInFlight: true } };
    return { allowed: false, next: state };
  }
  if (state.trialInFlight) return { allowed: false, next: state };
  return { allowed: true, next: { ...state, trialInFlight: true } };
}

export function circuitAfter(state: CircuitState, ok: boolean, now: number, threshold: number): CircuitState {
  if (ok) return closedCircuit();
  const failures = state.failures + 1;
  if (state.status === 'halfOpen' || failures >= threshold) return { status: 'open', failures, openedAt: now, trialInFlight: false };
  return { ...state, failures, trialInFlight: false };
}

export type SkipReason =
  | 'localUnconfigured'
  | 'localOffline'
  | 'localUnauthorized'
  | 'localNotAccepting'
  | 'modelUnavailable'
  | 'circuitOpen'
  | 'contextTooLarge'
  | 'localBusy'
  | 'providerUnconfigured';

// Whether a local attempt may be made now, or why not (so the call goes straight to the fallback)
export function localSkipReason(input: {
  health: LocalHealth | null;
  model: string;
  circuitAllowed: boolean;
  estimatedTokens: number;
  inFlight: number;
}): SkipReason | null {
  const h = input.health;
  if (!h || h.problem === 'unconfigured') return 'localUnconfigured';
  if (h.problem === 'accessDenied' || h.problem === 'unauthorized') return 'localUnauthorized';
  if (h.problem === 'notAccepting') return 'localNotAccepting';
  if (!h.ok) return 'localOffline';
  if (!h.allowedModels.includes(input.model) || !h.installedModels.includes(input.model)) return 'modelUnavailable';
  if (!input.circuitAllowed) return 'circuitOpen';
  if (input.estimatedTokens > Math.floor(contextTokensOf('local', input.model) * 0.75)) return 'contextTooLarge';
  if (input.inFlight >= Math.max(1, h.maxConcurrency)) return 'localBusy';
  return null;
}

// ---- Errors: which are worth a retry, and which may fail over ----

export type ErrorCategory =
  | 'timeout'
  | 'network'
  | 'rateLimited'
  | 'quotaExhausted'
  | 'serverError'
  | 'localBusy'
  | 'auth'
  | 'invalidRequest'
  | 'contextTooLarge'
  | 'canceled'
  | 'invalidOutput'
  | 'unknown';

export type Classified = { category: ErrorCategory; retryable: boolean; failover: boolean };

// Invalid requests and authentication failures are never retried (they'd fail the same way) and a cloud one never
// fails over to another model (the request itself is the problem). A local authentication failure does fail over:
// it means the Mac's gateway or Cloudflare refused us, which the cloud doesn't depend on.
export function classifyError(input: { status?: number | null; name?: string; message?: string; type?: string | null }, provider: Provider): Classified {
  const status = input.status ?? null;
  const name = input.name ?? '';
  const message = input.message ?? '';
  const local = provider === 'local';
  if (name === 'TimeoutError' || /timed? ?out/i.test(message)) return { category: 'timeout', retryable: !local, failover: true };
  if (name === 'AbortError' || /aborted|canceled/i.test(message)) return { category: 'canceled', retryable: false, failover: false };
  if (input.type === 'local_busy' || input.type === 'local_development') return { category: 'localBusy', retryable: false, failover: true };
  // Out of credits is a 429 too, but waiting won't fix it: no retry, straight to the fallback (another provider may work)
  if (input.type === 'insufficient_quota' || /no credits|insufficient[_ ]quota|credit balance/i.test(message)) return { category: 'quotaExhausted', retryable: false, failover: true };
  if (status === 429) return { category: 'rateLimited', retryable: !local, failover: true };
  if (status === 401 || status === 403) return { category: 'auth', retryable: false, failover: local };
  if (status === 413 || /context|too (long|large)|maximum.*tokens/i.test(message)) return { category: 'contextTooLarge', retryable: false, failover: local };
  if (status !== null && status >= 400 && status < 500) return { category: 'invalidRequest', retryable: false, failover: local };
  if (status !== null && status >= 500) return { category: 'serverError', retryable: !local, failover: true };
  if (/fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|network|tunnel/i.test(message)) return { category: 'network', retryable: !local, failover: true };
  return { category: 'unknown', retryable: false, failover: local };
}

// Exponential backoff with jitter for cloud retries: 0.5 s, 1 s, 2 s... capped at 8 s
export const retryDelayMs = (attempt: number, random = Math.random()) => Math.min(8_000, 500 * 2 ** attempt) * (0.75 + random * 0.5);
