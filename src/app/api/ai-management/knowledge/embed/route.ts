import { NextResponse } from 'next/server';
import { embed } from '@/lib/ai/gateway';
import { adminRoute, errorResponse, readJson } from '@/lib/ai/routeHelpers';

// Generate an embedding for a text ({ text }) and show its shape: model, dimensions, norm and the first values
export async function POST(request: Request) {
  const auth = await adminRoute({ ai: true, rate: { name: 'knowledge-search', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const b = await readJson(request, 32 * 1024);
    const text = typeof b.text === 'string' ? b.text.trim().slice(0, 8_000) : '';
    if (!text) return NextResponse.json({ error: 'Enter some text' }, { status: 400 });
    const out = await embed({ texts: [text], userId: auth.user.id, correlationId: 'embedding-test' });
    const v = out.vectors[0];
    return NextResponse.json({ model: out.model, dimensions: out.dimensions, norm: Math.sqrt(v.reduce((s, x) => s + x * x, 0)), preview: v.slice(0, 16), tokens: out.tokens, costUsd: out.costUsd, requestId: out.requestId });
  } catch (error) {
    return errorResponse(error, 'Embedding failed');
  }
}
