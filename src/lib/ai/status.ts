import { overviewStats } from './activity';
import { CLOUD_PROVIDERS, EMBEDDING_MODELS, type CloudProvider } from './catalog';
import { providerKeySet, testProviderKey } from './cloudProviders';
import { cachedLocalHealth, localHealth, localRuntime, localSetup } from './localGateway';
import { planRoute } from './routing';
import { getAiConfig } from './settings';
import { knowledgeStats } from '../knowledge/knowledge';
import { memoryApi, memoryConfigured, memorySetup } from '../memory/memoryClient';

// Everything the Overview tab shows, from live checks and the activity log: nothing estimated is shown as measured,
// and nothing is made up when a source can't answer (it says unavailable instead).

type ProviderCheck = { ok: boolean; status: number | null; latencyMs: number; message: string; checkedAt: number };
const KEY = Symbol.for('clarivex.ai.status');
const g = globalThis as unknown as { [KEY]?: { providers: Partial<Record<CloudProvider, ProviderCheck>>; memory: { at: number; value: MemoryHealth } | null } };
const cache = () => (g[KEY] ??= { providers: {}, memory: null });

type MemoryHealth = { available: boolean; message: string; embeddingModel: string | null; total: number | null; checkedAt: string };

export async function checkProviders(): Promise<Partial<Record<CloudProvider, ProviderCheck>>> {
  const c = cache();
  await Promise.all(
    CLOUD_PROVIDERS.filter(providerKeySet).map(async (p) => {
      c.providers[p] = { ...(await testProviderKey(p)), checkedAt: Date.now() };
    })
  );
  return c.providers;
}

async function memoryHealth(force: boolean): Promise<MemoryHealth> {
  const c = cache();
  if (!force && c.memory && Date.now() - c.memory.at < 30_000) return c.memory.value;
  let value: MemoryHealth;
  if (!memoryConfigured()) {
    value = { available: false, message: 'Not configured (MEMORY_API_URL, MEMORY_API_KEY)', embeddingModel: null, total: null, checkedAt: new Date().toISOString() };
  } else {
    try {
      const [h, list] = await Promise.all([memoryApi.health(), memoryApi.list({ limit: 1 }).catch(() => null)]);
      value = {
        available: h.ok && h.enabled,
        message: !h.enabled ? 'The Memory Service is switched off' : h.ollama.circuitOpen ? 'Available (local embeddings unavailable: keyword retrieval)' : 'Available',
        embeddingModel: h.embeddingModel,
        total: list?.total ?? null,
        checkedAt: new Date().toISOString(),
      };
    } catch (error) {
      value = { available: false, message: (error as Error).message.slice(0, 200), embeddingModel: null, total: null, checkedAt: new Date().toISOString() };
    }
  }
  c.memory = { at: Date.now(), value };
  return value;
}

export async function aiStatus(options: { force?: boolean } = {}) {
  const stored = await getAiConfig();
  const config = stored.config;
  const setup = localSetup(config);
  const [health, stats, kb, memory] = await Promise.all([
    localHealth(config, { force: options.force }),
    overviewStats().catch(() => null),
    knowledgeStats().catch(() => null),
    memoryHealth(!!options.force),
  ]);
  const runtime = localRuntime();
  const plan = planRoute(config, 'general');
  const primary = plan.ok ? plan.targets[0] : null;
  const fallback = plan.ok ? (plan.targets.find((t) => t.role === 'fallback') ?? null) : null;
  const cloudflare = !setup.gatewayUrl
    ? 'notConfigured'
    : setup.direct
      ? 'direct'
      : health.problem === 'unconfigured'
        ? 'notConfigured'
        : health.problem === 'accessDenied'
          ? 'accessDenied'
          : health.problem === 'unreachable'
            ? 'unreachable'
            : health.problem === 'badResponse'
              ? 'badResponse'
              : 'connected';
  const embeddingInfo = EMBEDDING_MODELS[config.embedding.model];
  const embeddingAvailable =
    embeddingInfo.provider === 'openai' ? providerKeySet('openai') : health.ok && health.allowedModels.includes(config.embedding.model) && health.installedModels.some((m) => m === config.embedding.model || m === `${config.embedding.model}:latest`);
  return {
    version: stored.version,
    updatedAt: stored.updatedAt,
    updatedBy: stored.updatedBy,
    executionMode: config.global.executionMode,
    fallbackEnabled: config.global.fallbackEnabled,
    primary,
    fallback,
    local: {
      setup,
      health,
      circuit: runtime.circuit,
      inFlight: runtime.inFlight,
      lastSuccessAt: runtime.lastSuccessAt ? new Date(runtime.lastSuccessAt).toISOString() : (stats?.lastLocalSuccessAt ?? null),
      lastSuccessModel: runtime.lastSuccessModel,
    },
    cloud: CLOUD_PROVIDERS.map((p) => ({ provider: p, keySet: providerKeySet(p), check: cache().providers[p] ?? null })),
    cloudflare,
    embedding: { model: config.embedding.model, provider: embeddingInfo.provider, available: embeddingAvailable },
    memory: { ...memory, setup: memorySetup() },
    stats,
    knowledge: kb ? { vectors: kb.vectors.active, totalVectors: kb.vectors.total, documents: kb.documents.total } : null,
    lastHealthCheck: health.checkedAt ? new Date(health.checkedAt).toISOString() : null,
  };
}

export const lastLocalHealth = cachedLocalHealth;
