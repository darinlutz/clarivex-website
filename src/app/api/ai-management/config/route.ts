import { NextResponse } from 'next/server';
import { CLOUD_MODEL_IDS, CLOUD_MODELS, EMBEDDING_MODELS, KNOWN_LOCAL_MODELS, PROVIDER_KEYS } from '@/lib/ai/catalog';
import { providerKeySet } from '@/lib/ai/cloudProviders';
import { defaultFeature, LIMITS } from '@/lib/ai/config';
import { AI_FEATURE_IDS, AI_FEATURES, isAiFeature } from '@/lib/ai/features';
import { cachedLocalHealth, localSetup } from '@/lib/ai/localGateway';
import { adminRoute, errorResponse, readJson } from '@/lib/ai/routeHelpers';
import { getAiConfig, saveAiConfig } from '@/lib/ai/settings';

// GET: the AI Management settings and what can be chosen; PUT { expectedVersion, config } saves them whole (409 when
// someone saved in between); PUT { expectedVersion, resetFeature } puts one feature back to its defaults. Credentials
// are never part of either: only whether each one is set.
export async function GET() {
  const auth = await adminRoute();
  if (auth instanceof NextResponse) return auth;
  try {
    const stored = await getAiConfig({ fresh: true });
    const health = cachedLocalHealth();
    return NextResponse.json({
      ...stored,
      catalog: {
        cloudModels: CLOUD_MODEL_IDS.map((id) => ({ id, ...CLOUD_MODELS[id], available: providerKeySet(CLOUD_MODELS[id].provider) })),
        providerKeys: Object.fromEntries(Object.entries(PROVIDER_KEYS).map(([p, env]) => [p, { env, set: providerKeySet(p as keyof typeof PROVIDER_KEYS) }])),
        knownLocalModels: KNOWN_LOCAL_MODELS,
        discoveredLocalModels: health ? { allowed: health.allowedModels, installed: health.installedModels, loaded: health.loadedModels, checkedAt: new Date(health.checkedAt).toISOString() } : null,
        embeddingModels: EMBEDDING_MODELS,
        features: AI_FEATURE_IDS.map((id) => ({ id, ...AI_FEATURES[id] })),
        limits: LIMITS,
        local: localSetup(stored.config),
      },
    }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Failed to load the AI settings');
  }
}

export async function PUT(request: Request) {
  const auth = await adminRoute({ rate: { name: 'config', perMinute: 30 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const body = await readJson(request, 128 * 1024);
    const expectedVersion = Number(body.expectedVersion);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) return NextResponse.json({ error: 'expectedVersion is required' }, { status: 400 });
    if (body.resetFeature !== undefined) {
      if (!isAiFeature(body.resetFeature)) return NextResponse.json({ error: 'Unknown feature' }, { status: 400 });
      const current = (await getAiConfig({ fresh: true })).config;
      const next = { ...current, features: { ...current.features, [body.resetFeature]: defaultFeature(body.resetFeature) } };
      return NextResponse.json(await saveAiConfig(next, expectedVersion, auth.user.id, { resetFeature: body.resetFeature }));
    }
    if (!body.config || typeof body.config !== 'object') return NextResponse.json({ error: 'config is required' }, { status: 400 });
    const before = (await getAiConfig({ fresh: true })).config;
    const saved = await saveAiConfig(body.config, expectedVersion, auth.user.id, { section: typeof body.section === 'string' ? body.section.slice(0, 40) : 'all' });
    // What changed, for the audit log and the server log (no secrets are in the settings)
    if (before.global.executionMode !== saved.config.global.executionMode || before.global.fallbackEnabled !== saved.config.global.fallbackEnabled) {
      console.warn(`AI execution mode ${saved.config.global.executionMode}, fallback ${saved.config.global.fallbackEnabled ? 'on' : 'off'} (user ${auth.user.id})`);
    }
    return NextResponse.json(saved);
  } catch (error) {
    return errorResponse(error, 'Failed to save the AI settings');
  }
}
