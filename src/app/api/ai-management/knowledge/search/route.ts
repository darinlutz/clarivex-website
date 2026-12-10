import { NextResponse } from 'next/server';
import { adminRoute, errorResponse, readJson } from '@/lib/ai/routeHelpers';
import { isKnowledgeNamespace, KNOWLEDGE_NAMESPACES, searchKnowledge } from '@/lib/knowledge/knowledge';
import { memoryApi } from '@/lib/memory/memoryClient';

// Search the knowledge base ({ query, namespaces?, limit?, minSimilarity?, source: 'knowledge' }) or, with
// source 'memory', the shared memory's own semantic index (RacingCoach's embeddings, through the Memory API and
// only the namespaces Clarivex's key is granted)
export async function POST(request: Request) {
  const auth = await adminRoute({ ai: true, rate: { name: 'knowledge-search', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const b = await readJson(request, 16 * 1024);
    const q = typeof b.query === 'string' ? b.query.trim().slice(0, 4_000) : '';
    if (!q) return NextResponse.json({ error: 'Type a query' }, { status: 400 });
    const limit = Math.min(50, Math.max(1, Number(b.limit) || 10));
    if (b.source === 'memory') {
      const namespaces = Array.isArray(b.memoryNamespaces) ? b.memoryNamespaces.filter((n): n is string => typeof n === 'string').slice(0, 20) : undefined;
      const r = await memoryApi.search({ query: q, mode: 'semantic', namespaces, limit });
      return NextResponse.json({
        mode: r.mode,
        degraded: r.degraded,
        hits: r.results.map((x) => ({ id: x.id, similarity: x.semantic ?? x.score ?? 0, score: x.score, title: x.memory?.title ?? '', content: x.memory?.content ?? '', namespace: x.memory?.namespacePath ?? '', source: 'memory' })),
      });
    }
    const namespaces = Array.isArray(b.namespaces) ? b.namespaces.filter(isKnowledgeNamespace) : [...KNOWLEDGE_NAMESPACES];
    const minSimilarity = typeof b.minSimilarity === 'number' ? Math.min(0.99, Math.max(0, b.minSimilarity)) : undefined;
    const r = await searchKnowledge({ query: q, namespaces, limit, minSimilarity, userId: auth.user.id, correlationId: 'knowledge-search' });
    return NextResponse.json({ mode: r.mode, degraded: r.degraded, model: r.model, searched: r.searched, hits: r.hits.map((h) => ({ ...h, source: 'knowledge' })) });
  } catch (error) {
    return errorResponse(error, 'Search failed');
  }
}
