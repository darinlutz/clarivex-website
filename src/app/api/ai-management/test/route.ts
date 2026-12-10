import { NextResponse } from 'next/server';
import { isCloudModel, isLocalModelName, CLOUD_MODELS } from '@/lib/ai/catalog';
import { runAi } from '@/lib/ai/gateway';
import { localHealth, resetCircuit } from '@/lib/ai/localGateway';
import { adminRoute, errorResponse, readJson } from '@/lib/ai/routeHelpers';
import { audit, getAiConfig } from '@/lib/ai/settings';
import { checkProviders } from '@/lib/ai/status';

// The test buttons (Admins): connection checks the local gateway's /health now (Cloudflare and the signature with it)
// and refreshes the discovered models; providers checks each cloud key with a cheap authenticated call; inference
// runs one short real request on exactly the model named, with no fallback, logged like any other (operation test);
// resetCircuit closes the local circuit breaker.
export async function POST(request: Request) {
  const body = await readJson(request, 8 * 1024).catch(() => ({}) as Record<string, unknown>);
  const action = body.action;
  const auth = await adminRoute({ ai: action === 'inference', rate: { name: 'test', perMinute: 20 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const config = (await getAiConfig({ fresh: true })).config;
    if (action === 'connection' || action === 'refreshModels') return NextResponse.json({ health: await localHealth(config, { force: true }) });
    if (action === 'providers') return NextResponse.json({ providers: await checkProviders() });
    if (action === 'resetCircuit') {
      resetCircuit();
      await audit(auth.user.id, 'local.resetCircuit', null);
      return NextResponse.json({ ok: true });
    }
    if (action === 'inference') {
      const provider = body.provider;
      const model = body.model;
      const valid = provider === 'local' ? isLocalModelName(model) : isCloudModel(model) && CLOUD_MODELS[model].provider === provider;
      if (!valid) return NextResponse.json({ error: 'Pick a provider and one of its models' }, { status: 400 });
      const prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.slice(0, 2_000) : 'Reply with one short sentence confirming you are working, and name the model you are.';
      const result = await runAi({
        feature: 'general',
        operation: 'test',
        userId: auth.user.id,
        only: { provider: provider as 'local' | 'openai' | 'anthropic', model: model as string, role: 'primary' },
        messages: [{ role: 'user', content: prompt }],
        settings: { maxOutputTokens: 300 },
      });
      return NextResponse.json({ result: { text: result.text.slice(0, 4_000), provider: result.provider, model: result.model, durationMs: result.durationMs, inputTokens: result.inputTokens, outputTokens: result.outputTokens, costUsd: result.costUsd, requestId: result.requestId, attempts: result.attempts } });
    }
    return NextResponse.json({ error: 'Unknown test' }, { status: 400 });
  } catch (error) {
    return errorResponse(error, 'The test failed');
  }
}
