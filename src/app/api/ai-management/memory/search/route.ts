import { NextResponse } from 'next/server';
import { isAllowedMemoryNamespace } from '@/lib/ai/config';
import { adminRoute, errorResponse, readJson } from '@/lib/ai/routeHelpers';
import { memoryApi } from '@/lib/memory/memoryClient';

// Semantic, hybrid or keyword search of memories ({ query, mode, namespaces?, limit? }), with relevance scores
export async function POST(request: Request) {
  const auth = await adminRoute({ rate: { name: 'memory-search', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const b = await readJson(request, 16 * 1024);
    const q = typeof b.query === 'string' ? b.query.trim().slice(0, 2_000) : '';
    if (!q) return NextResponse.json({ error: 'Type a query' }, { status: 400 });
    const mode = b.mode === 'keyword' || b.mode === 'semantic' ? b.mode : 'hybrid';
    const namespaces = Array.isArray(b.namespaces) ? b.namespaces.filter(isAllowedMemoryNamespace).slice(0, 20) : undefined;
    return NextResponse.json(await memoryApi.search({ query: q, mode, namespaces: namespaces?.length ? namespaces : undefined, limit: Math.min(100, Math.max(1, Number(b.limit) || 25)) }));
  } catch (error) {
    return errorResponse(error, 'Memory search failed');
  }
}
