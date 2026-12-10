import { NextResponse } from 'next/server';
import { isAllowedMemoryNamespace } from '@/lib/ai/config';
import { buildContext, selectMemories } from '@/lib/ai/contextRules';
import { adminRoute, errorResponse, readJson } from '@/lib/ai/routeHelpers';
import { currentAiConfig } from '@/lib/ai/settings';
import { memoryApi } from '@/lib/memory/memoryClient';

// Retrieval testing: exactly what AI Chat would put in front of the model for this question, with the memories the
// relevance threshold and limit kept and the ones they dropped
export async function POST(request: Request) {
  const auth = await adminRoute({ rate: { name: 'memory-search', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const b = await readJson(request, 16 * 1024);
    const q = typeof b.query === 'string' ? b.query.trim().slice(0, 2_000) : '';
    if (!q) return NextResponse.json({ error: 'Type a question' }, { status: 400 });
    const config = await currentAiConfig();
    const namespaces = Array.isArray(b.namespaces) && b.namespaces.length ? b.namespaces.filter(isAllowedMemoryNamespace) : config.memory.readNamespaces;
    const started = performance.now();
    const r = await memoryApi.retrieve({ query: q, namespaces }, undefined, 10_000);
    const all = r.memories.map((m) => ({ id: m.id, title: m.title, content: m.content, namespace: m.namespace, category: m.category, score: m.score }));
    const kept = selectMemories(all, config.memory.retrievalLimit, config.memory.minRelevance);
    const built = buildContext(kept, [], 8_000);
    return NextResponse.json({
      namespaces,
      mode: r.mode,
      degraded: r.degraded,
      latencyMs: Math.round(performance.now() - started),
      threshold: config.memory.minRelevance,
      limit: config.memory.retrievalLimit,
      kept,
      dropped: all.filter((m) => !kept.some((k) => k.id === m.id)),
      context: built.text,
      tokens: built.tokens,
    });
  } catch (error) {
    return errorResponse(error, 'Retrieval test failed');
  }
}
