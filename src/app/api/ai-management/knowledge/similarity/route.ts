import { NextResponse } from 'next/server';
import { cosine } from '@/lib/ai/contextRules';
import { embed } from '@/lib/ai/gateway';
import { adminRoute, errorResponse, readJson } from '@/lib/ai/routeHelpers';

// Semantic similarity of two texts with the active embedding model ({ a, b }): their cosine similarity
export async function POST(request: Request) {
  const auth = await adminRoute({ ai: true, rate: { name: 'knowledge-search', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const b = await readJson(request, 32 * 1024);
    const a = typeof b.a === 'string' ? b.a.trim().slice(0, 8_000) : '';
    const c = typeof b.b === 'string' ? b.b.trim().slice(0, 8_000) : '';
    if (!a || !c) return NextResponse.json({ error: 'Enter two texts' }, { status: 400 });
    const out = await embed({ texts: [a, c], userId: auth.user.id, correlationId: 'similarity-test' });
    return NextResponse.json({ similarity: cosine(out.vectors[0], out.vectors[1]), model: out.model, dimensions: out.dimensions, costUsd: out.costUsd });
  } catch (error) {
    return errorResponse(error, 'Similarity test failed');
  }
}
