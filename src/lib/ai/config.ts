// The AI Management settings (docs/ai-management.md): global execution mode and fallback, the local gateway, the cloud
// defaults, each feature's routing, the knowledge base's embedding model and the memory settings. Saved whole as JSON in
// clarivex."SiteSettings" (key ai_management, src/lib/ai/settings.ts) with a version for optimistic concurrency.
// Pure: parseAiConfig makes anything saved or posted whole and safe, so a bad value can never turn on a cloud call for
// a Local Only feature or break routing. Credentials are never part of it: they stay in the server's environment.

import {
  CLOUD_MODELS,
  isCloudModel,
  isCloudProvider,
  isEmbeddingModel,
  isLocalModelName,
  isModelFor,
  isProvider,
  type CloudModel,
  type CloudProvider,
  type EmbeddingModel,
  type Provider,
} from './catalog.ts';
import { AI_FEATURE_IDS, AI_FEATURES, type AiFeature } from './features.ts';

export type ExecutionMode = 'local' | 'cloud';
export const ROUTING_POLICIES = ['inherit', 'preferLocal', 'localOnly', 'cloudOnly'] as const;
export type RoutingPolicy = (typeof ROUTING_POLICIES)[number];
export const REASONING_EFFORTS = ['none', 'low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export type ModelRef = { provider: Provider; model: string };
export type CloudModelRef = { provider: CloudProvider; model: CloudModel };

export type GlobalConfig = {
  executionMode: ExecutionMode;
  // Local mode only: an eligible local failure goes to the cloud fallback model
  fallbackEnabled: boolean;
  local: {
    // Empty: LOCAL_AI_GATEWAY_URL from the environment
    endpoint: string;
    defaultModel: string;
    connectTimeoutMs: number;
    requestTimeoutMs: number;
    healthCheckIntervalMs: number;
    // Consecutive local failures that open the circuit, and how long it stays open before one trial
    circuitFailures: number;
    circuitOpenMs: number;
  };
  cloud: {
    defaultModel: CloudModelRef;
    fallbackModel: CloudModelRef | null;
    temperature: number;
    maxOutputTokens: number;
    // A request whose estimated input is over this share of the model's context is refused rather than truncated
    contextWindowTokens: number;
    reasoningEffort: ReasoningEffort;
    streaming: boolean;
    maxRetries: number;
  };
};

export type FeatureRouting = {
  enabled: boolean;
  // true: everything below is ignored and the global settings apply
  inherit: boolean;
  policy: RoutingPolicy;
  primary: ModelRef | null;
  fallback: ModelRef | null;
  temperature: number | null;
  maxOutputTokens: number | null;
  timeoutMs: number | null;
  memoryRetrieval: boolean;
  embeddingRetrieval: boolean;
};

export type EmbeddingConfig = { model: EmbeddingModel; chunkChars: number; chunkOverlap: number; maxResults: number; minSimilarity: number };

export type MemoryConfig = {
  // Queue extraction (RacingCoach's /extract, into its Approval Queue) after each persistent chat turn
  autoExtract: boolean;
  retrievalLimit: number;
  minRelevance: number;
  // The namespaces chat reads, and where new memories go. Never users/ (customer data): RacingCoach refuses it too
  readNamespaces: string[];
  writeNamespace: string;
  consolidationEnabled: boolean;
  // Memories created from Clarivex expire after this many days; 0 keeps them
  retentionDays: number;
  duplicateThreshold: number;
};

export type AiConfig = {
  global: GlobalConfig;
  features: Record<AiFeature, FeatureRouting>;
  embedding: EmbeddingConfig;
  memory: MemoryConfig;
};

export const LIMITS = {
  connectTimeoutMs: { min: 500, max: 30_000 },
  requestTimeoutMs: { min: 5_000, max: 600_000 },
  healthCheckIntervalMs: { min: 5_000, max: 600_000 },
  circuitFailures: { min: 1, max: 20 },
  circuitOpenMs: { min: 5_000, max: 3_600_000 },
  temperature: { min: 0, max: 2 },
  maxOutputTokens: { min: 64, max: 64_000 },
  contextWindowTokens: { min: 1_024, max: 1_000_000 },
  maxRetries: { min: 0, max: 5 },
  chunkChars: { min: 200, max: 8_000 },
  chunkOverlap: { min: 0, max: 2_000 },
  maxResults: { min: 1, max: 50 },
  minSimilarity: { min: 0, max: 0.99 },
  retrievalLimit: { min: 1, max: 50 },
  minRelevance: { min: 0, max: 1 },
  retentionDays: { min: 0, max: 3_650 },
  duplicateThreshold: { min: 0.5, max: 1 },
} as const;

export const MEMORY_NAMESPACE = /^[a-z0-9][a-z0-9-]{0,47}(\/[a-z0-9][a-z0-9-]{0,47}){0,5}$/;
// Never the customers' root: their spaces are only ever reached by RacingCoach acting for that user
export const isAllowedMemoryNamespace = (v: unknown): v is string => typeof v === 'string' && MEMORY_NAMESPACE.test(v) && v !== 'users' && !v.startsWith('users/');

export function defaultFeature(feature: AiFeature): FeatureRouting {
  const d = AI_FEATURES[feature];
  return {
    enabled: true,
    inherit: !d.sensitive,
    policy: d.sensitive ? 'preferLocal' : 'inherit',
    primary: null,
    fallback: null,
    temperature: null,
    maxOutputTokens: null,
    timeoutMs: null,
    memoryRetrieval: d.memoryRetrieval,
    embeddingRetrieval: d.embeddingRetrieval,
  };
}

export function defaultAiConfig(): AiConfig {
  return {
    global: {
      executionMode: 'cloud',
      fallbackEnabled: true,
      local: {
        endpoint: '',
        defaultModel: 'gpt-oss:20b',
        connectTimeoutMs: 5_000,
        requestTimeoutMs: 120_000,
        healthCheckIntervalMs: 30_000,
        circuitFailures: 3,
        circuitOpenMs: 60_000,
      },
      cloud: {
        defaultModel: { provider: 'openai', model: 'gpt-4.1-mini' },
        fallbackModel: { provider: 'openai', model: 'gpt-4o-mini' },
        temperature: 0.7,
        maxOutputTokens: 4096,
        contextWindowTokens: 128_000,
        reasoningEffort: 'low',
        streaming: true,
        maxRetries: 2,
      },
    },
    features: Object.fromEntries(AI_FEATURE_IDS.map((f) => [f, defaultFeature(f)])) as Record<AiFeature, FeatureRouting>,
    embedding: { model: 'text-embedding-3-small', chunkChars: 1_500, chunkOverlap: 200, maxResults: 8, minSimilarity: 0.25 },
    memory: {
      autoExtract: false,
      retrievalLimit: 8,
      minRelevance: 0.3,
      readNamespaces: ['personal', 'clarivex'],
      writeNamespace: 'personal',
      consolidationEnabled: true,
      retentionDays: 0,
      duplicateThreshold: 0.8,
    },
  };
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown, l: { min: number; max: number }, fallback: number, integer = true) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return fallback;
  const c = Math.min(l.max, Math.max(l.min, n));
  return integer ? Math.round(c) : c;
};
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const oneOf = <T extends string>(v: unknown, values: readonly T[], fallback: T): T => (typeof v === 'string' && (values as readonly string[]).includes(v) ? (v as T) : fallback);

function cloudRef(v: unknown): CloudModelRef | null {
  const o = obj(v);
  if (!isCloudProvider(o.provider) || !isCloudModel(o.model) || CLOUD_MODELS[o.model].provider !== o.provider) return null;
  return { provider: o.provider, model: o.model };
}

function modelRef(v: unknown): ModelRef | null {
  const o = obj(v);
  if (!isProvider(o.provider) || !isModelFor(o.provider, o.model)) return null;
  return { provider: o.provider, model: o.model };
}

// Only an https origin (the Cloudflare Tunnel hostname), or http on this computer while developing. No path, query or
// credentials, so nothing can ride along with the signed requests.
export function validGatewayUrl(value: unknown, production: boolean): string | null {
  if (typeof value !== 'string' || value.length > 200) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return null;
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && local && !production) return url.origin;
  return null;
}

export function parseFeature(raw: unknown, feature: AiFeature): FeatureRouting {
  const d = defaultFeature(feature);
  const o = obj(raw);
  const def = AI_FEATURES[feature];
  const isEmbedding = def.kind === 'embedding';
  return {
    enabled: bool(o.enabled, d.enabled),
    // The embedding feature's model is the Embeddings tab's, never routed
    inherit: isEmbedding ? true : bool(o.inherit, d.inherit),
    policy: isEmbedding ? 'inherit' : oneOf(o.policy, ROUTING_POLICIES, d.policy),
    primary: isEmbedding ? null : o.primary === null ? null : (modelRef(o.primary) ?? d.primary),
    fallback: isEmbedding ? null : o.fallback === null ? null : (modelRef(o.fallback) ?? d.fallback),
    temperature: o.temperature === null || o.temperature === undefined || o.temperature === '' ? null : num(o.temperature, LIMITS.temperature, def.defaultTemperature, false),
    maxOutputTokens: o.maxOutputTokens === null || o.maxOutputTokens === undefined || o.maxOutputTokens === '' ? null : num(o.maxOutputTokens, LIMITS.maxOutputTokens, def.defaultMaxOutputTokens),
    timeoutMs: o.timeoutMs === null || o.timeoutMs === undefined || o.timeoutMs === '' ? null : num(o.timeoutMs, LIMITS.requestTimeoutMs, def.defaultTimeoutMs),
    memoryRetrieval: bool(o.memoryRetrieval, d.memoryRetrieval),
    embeddingRetrieval: bool(o.embeddingRetrieval, d.embeddingRetrieval),
  };
}

export function parseAiConfig(raw: unknown, production = false): AiConfig {
  const d = defaultAiConfig();
  const o = obj(raw);
  const g = obj(o.global);
  const l = obj(g.local);
  const c = obj(g.cloud);
  const e = obj(o.embedding);
  const m = obj(o.memory);
  const features = obj(o.features);
  const endpoint = typeof l.endpoint === 'string' && l.endpoint.trim() ? validGatewayUrl(l.endpoint.trim(), production) : null;
  const readNamespaces = Array.isArray(m.readNamespaces) ? [...new Set(m.readNamespaces.filter(isAllowedMemoryNamespace))].slice(0, 20) : d.memory.readNamespaces;
  const chunkChars = num(e.chunkChars, LIMITS.chunkChars, d.embedding.chunkChars);
  return {
    global: {
      executionMode: oneOf(g.executionMode, ['local', 'cloud'] as const, d.global.executionMode),
      fallbackEnabled: bool(g.fallbackEnabled, d.global.fallbackEnabled),
      local: {
        endpoint: endpoint ?? '',
        defaultModel: isLocalModelName(l.defaultModel) ? l.defaultModel : d.global.local.defaultModel,
        connectTimeoutMs: num(l.connectTimeoutMs, LIMITS.connectTimeoutMs, d.global.local.connectTimeoutMs),
        requestTimeoutMs: num(l.requestTimeoutMs, LIMITS.requestTimeoutMs, d.global.local.requestTimeoutMs),
        healthCheckIntervalMs: num(l.healthCheckIntervalMs, LIMITS.healthCheckIntervalMs, d.global.local.healthCheckIntervalMs),
        circuitFailures: num(l.circuitFailures, LIMITS.circuitFailures, d.global.local.circuitFailures),
        circuitOpenMs: num(l.circuitOpenMs, LIMITS.circuitOpenMs, d.global.local.circuitOpenMs),
      },
      cloud: {
        defaultModel: cloudRef(c.defaultModel) ?? d.global.cloud.defaultModel,
        fallbackModel: c.fallbackModel === null ? null : (cloudRef(c.fallbackModel) ?? d.global.cloud.fallbackModel),
        temperature: num(c.temperature, LIMITS.temperature, d.global.cloud.temperature, false),
        maxOutputTokens: num(c.maxOutputTokens, LIMITS.maxOutputTokens, d.global.cloud.maxOutputTokens),
        contextWindowTokens: num(c.contextWindowTokens, LIMITS.contextWindowTokens, d.global.cloud.contextWindowTokens),
        reasoningEffort: oneOf(c.reasoningEffort, REASONING_EFFORTS, d.global.cloud.reasoningEffort),
        streaming: bool(c.streaming, d.global.cloud.streaming),
        maxRetries: num(c.maxRetries, LIMITS.maxRetries, d.global.cloud.maxRetries),
      },
    },
    features: Object.fromEntries(AI_FEATURE_IDS.map((f) => [f, parseFeature(features[f], f)])) as Record<AiFeature, FeatureRouting>,
    embedding: {
      model: isEmbeddingModel(e.model) ? e.model : d.embedding.model,
      chunkChars,
      chunkOverlap: Math.min(num(e.chunkOverlap, LIMITS.chunkOverlap, d.embedding.chunkOverlap), Math.floor(chunkChars / 2)),
      maxResults: num(e.maxResults, LIMITS.maxResults, d.embedding.maxResults),
      minSimilarity: num(e.minSimilarity, LIMITS.minSimilarity, d.embedding.minSimilarity, false),
    },
    memory: {
      autoExtract: bool(m.autoExtract, d.memory.autoExtract),
      retrievalLimit: num(m.retrievalLimit, LIMITS.retrievalLimit, d.memory.retrievalLimit),
      minRelevance: num(m.minRelevance, LIMITS.minRelevance, d.memory.minRelevance, false),
      readNamespaces: readNamespaces.length ? readNamespaces : d.memory.readNamespaces,
      writeNamespace: isAllowedMemoryNamespace(m.writeNamespace) ? m.writeNamespace : d.memory.writeNamespace,
      consolidationEnabled: bool(m.consolidationEnabled, d.memory.consolidationEnabled),
      retentionDays: num(m.retentionDays, LIMITS.retentionDays, d.memory.retentionDays),
      duplicateThreshold: num(m.duplicateThreshold, LIMITS.duplicateThreshold, d.memory.duplicateThreshold, false),
    },
  };
}
