// The models the AI Management area offers (docs/ai-management.md). No imports, so client components and `node --test`
// can use it. Cloud models and prices come from TalkNinja's AI Model Control (src/lib/aiModelList.ts and
// aiModelPrices.ts there); local models are RacingCoach's (src/lib/localAi/config.ts there), served by the same Mac
// gateway. DeepSeek is left out, as in TalkNinja: it processes data in China with no transfer safeguard in place.

export const CLOUD_PROVIDERS = ['openai', 'anthropic'] as const;
export type CloudProvider = (typeof CLOUD_PROVIDERS)[number];
export type Provider = CloudProvider | 'local';
export const PROVIDERS: readonly Provider[] = ['local', ...CLOUD_PROVIDERS];

export const PROVIDER_LABELS: Record<Provider, string> = { local: 'Local (Mac)', openai: 'OpenAI', anthropic: 'Anthropic' };

// The environment variable each cloud provider's key is in; a provider without one isn't available
export const PROVIDER_KEYS: Record<CloudProvider, string> = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };

export const isProvider = (v: unknown): v is Provider => typeof v === 'string' && (PROVIDERS as readonly string[]).includes(v);
export const isCloudProvider = (v: unknown): v is CloudProvider => typeof v === 'string' && (CLOUD_PROVIDERS as readonly string[]).includes(v);

export type CloudModelInfo = {
  provider: CloudProvider;
  label: string;
  contextTokens: number;
  // List price in US dollars per million tokens (estimates from the providers' published standard tiers)
  price: { input: number; cachedInput: number; output: number };
  // gpt-5 and later take a reasoning effort and refuse a temperature; current Claude models refuse a temperature
  reasoning: boolean;
  temperature: boolean;
};

export const CLOUD_MODELS = {
  'gpt-4o-mini': { provider: 'openai', label: 'GPT-4o mini', contextTokens: 128_000, price: { input: 0.15, cachedInput: 0.075, output: 0.6 }, reasoning: false, temperature: true },
  'gpt-4o': { provider: 'openai', label: 'GPT-4o', contextTokens: 128_000, price: { input: 2.5, cachedInput: 1.25, output: 10 }, reasoning: false, temperature: true },
  'gpt-4.1-nano': { provider: 'openai', label: 'GPT-4.1 nano', contextTokens: 1_000_000, price: { input: 0.1, cachedInput: 0.025, output: 0.4 }, reasoning: false, temperature: true },
  'gpt-4.1-mini': { provider: 'openai', label: 'GPT-4.1 mini', contextTokens: 1_000_000, price: { input: 0.4, cachedInput: 0.1, output: 1.6 }, reasoning: false, temperature: true },
  'gpt-4.1': { provider: 'openai', label: 'GPT-4.1', contextTokens: 1_000_000, price: { input: 2, cachedInput: 0.5, output: 8 }, reasoning: false, temperature: true },
  'gpt-5-nano': { provider: 'openai', label: 'GPT-5 nano', contextTokens: 400_000, price: { input: 0.05, cachedInput: 0.005, output: 0.4 }, reasoning: true, temperature: false },
  'gpt-5-mini': { provider: 'openai', label: 'GPT-5 mini', contextTokens: 400_000, price: { input: 0.25, cachedInput: 0.025, output: 2 }, reasoning: true, temperature: false },
  'gpt-5': { provider: 'openai', label: 'GPT-5', contextTokens: 400_000, price: { input: 1.25, cachedInput: 0.125, output: 10 }, reasoning: true, temperature: false },
  'gpt-5.1': { provider: 'openai', label: 'GPT-5.1', contextTokens: 400_000, price: { input: 1.25, cachedInput: 0.125, output: 10 }, reasoning: true, temperature: false },
  'gpt-5.2': { provider: 'openai', label: 'GPT-5.2', contextTokens: 400_000, price: { input: 1.75, cachedInput: 0.175, output: 14 }, reasoning: true, temperature: false },
  'gpt-5.4-mini': { provider: 'openai', label: 'GPT-5.4 mini', contextTokens: 400_000, price: { input: 0.75, cachedInput: 0.075, output: 4.5 }, reasoning: true, temperature: false },
  'gpt-5.4': { provider: 'openai', label: 'GPT-5.4', contextTokens: 400_000, price: { input: 2.5, cachedInput: 0.25, output: 15 }, reasoning: true, temperature: false },
  'gpt-5.5': { provider: 'openai', label: 'GPT-5.5', contextTokens: 400_000, price: { input: 5, cachedInput: 0.5, output: 30 }, reasoning: true, temperature: false },
  'claude-haiku-4-5-20251001': { provider: 'anthropic', label: 'Claude Haiku 4.5', contextTokens: 200_000, price: { input: 1, cachedInput: 0.1, output: 5 }, reasoning: false, temperature: true },
  'claude-sonnet-5-5': { provider: 'anthropic', label: 'Claude Sonnet 5.5', contextTokens: 200_000, price: { input: 2, cachedInput: 0.2, output: 10 }, reasoning: true, temperature: false },
  'claude-opus-5-5': { provider: 'anthropic', label: 'Claude Opus 5.5', contextTokens: 200_000, price: { input: 4, cachedInput: 0.2, output: 20 }, reasoning: true, temperature: false },
} as const satisfies Record<string, CloudModelInfo>;

export type CloudModel = keyof typeof CLOUD_MODELS;
export const CLOUD_MODEL_IDS = Object.keys(CLOUD_MODELS) as CloudModel[];
export const isCloudModel = (v: unknown): v is CloudModel => typeof v === 'string' && Object.hasOwn(CLOUD_MODELS, v);
export const cloudModelsOf = (provider: CloudProvider) => CLOUD_MODEL_IDS.filter((m) => CLOUD_MODELS[m].provider === provider);

// The open-weight models RacingCoach's gateway is set up to run (LOCAL_AI_MODELS on the Mac). The gateway's /health
// says which are installed; others it reports are offered too, but only what its allowlist takes will run.
export type LocalModelInfo = { label: string; contextTokens: number; requestExtras: Record<string, unknown> };
export const KNOWN_LOCAL_MODELS: Record<string, LocalModelInfo> = {
  'gpt-oss:20b': { label: 'GPT-OSS 20B', contextTokens: 32_768, requestExtras: { reasoning_effort: 'low' } },
  'qwen3:8b': { label: 'Qwen3 8B', contextTokens: 32_768, requestExtras: { reasoning_effort: 'none' } },
};
export const DEFAULT_LOCAL_CONTEXT = 8_192;
export const localModelInfo = (model: string): LocalModelInfo =>
  KNOWN_LOCAL_MODELS[model] ?? { label: model, contextTokens: DEFAULT_LOCAL_CONTEXT, requestExtras: {} };

// An Ollama tag: name, optional namespace and tag (as the gateway's validModelName checks)
export const LOCAL_MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}(\/[a-z0-9][a-z0-9._-]{0,63})?(:[a-z0-9][a-z0-9._-]{0,63})?$/;
export const isLocalModelName = (v: unknown): v is string => typeof v === 'string' && LOCAL_MODEL_NAME.test(v);

export function isModelFor(provider: Provider, model: unknown): model is string {
  if (provider === 'local') return isLocalModelName(model);
  return isCloudModel(model) && CLOUD_MODELS[model].provider === provider;
}

export const modelLabel = (provider: Provider, model: string) =>
  provider === 'local' ? localModelInfo(model).label : isCloudModel(model) ? CLOUD_MODELS[model].label : model;

export const contextTokensOf = (provider: Provider, model: string) =>
  provider === 'local' ? localModelInfo(model).contextTokens : isCloudModel(model) ? CLOUD_MODELS[model].contextTokens : 8_192;

// ---- Embeddings: never switched automatically, since vectors of different models can't be compared ----

export type EmbeddingProvider = 'openai' | 'local';
export type EmbeddingModelInfo = { provider: EmbeddingProvider; label: string; dimensions: number; pricePerMillion: number };

export const EMBEDDING_MODELS = {
  'text-embedding-3-small': { provider: 'openai', label: 'OpenAI text-embedding-3-small', dimensions: 1536, pricePerMillion: 0.02 },
  'text-embedding-3-large': { provider: 'openai', label: 'OpenAI text-embedding-3-large', dimensions: 3072, pricePerMillion: 0.13 },
  // RacingCoach's Memory Service default (src/lib/memory/rules.ts there)
  'qwen3-embedding:0.6b': { provider: 'local', label: 'Qwen3 Embedding 0.6B (local)', dimensions: 1024, pricePerMillion: 0 },
  'nomic-embed-text': { provider: 'local', label: 'Nomic Embed Text (local)', dimensions: 768, pricePerMillion: 0 },
} as const satisfies Record<string, EmbeddingModelInfo>;

export type EmbeddingModel = keyof typeof EMBEDDING_MODELS;
export const EMBEDDING_MODEL_IDS = Object.keys(EMBEDDING_MODELS) as EmbeddingModel[];
export const isEmbeddingModel = (v: unknown): v is EmbeddingModel => typeof v === 'string' && Object.hasOwn(EMBEDDING_MODELS, v);

// Bumped when the way text is chunked or embedded changes, so older vectors are re-made rather than mixed
export const EMBEDDING_VERSION = 'v1';

// ---- Cost ----

export type Usage = { inputTokens: number | null; cachedInputTokens?: number | null; outputTokens: number | null };

// The list-price estimate of a call: 0 for local (no external API charge), null when nothing is known
export function estimateCost(provider: Provider, model: string, usage: Usage): number | null {
  if (provider === 'local') return 0;
  if (!isCloudModel(model) || (usage.inputTokens === null && usage.outputTokens === null)) return null;
  const price = CLOUD_MODELS[model].price;
  const cached = usage.cachedInputTokens ?? 0;
  const uncached = Math.max((usage.inputTokens ?? 0) - cached, 0);
  return (uncached * price.input + cached * price.cachedInput + (usage.outputTokens ?? 0) * price.output) / 1_000_000;
}

export function estimateEmbeddingCost(model: string, tokens: number): number | null {
  if (!isEmbeddingModel(model)) return null;
  return (tokens * EMBEDDING_MODELS[model].pricePerMillion) / 1_000_000;
}

// About 4 characters a token, rounded up; errs high, which keeps requests inside a model's context
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
