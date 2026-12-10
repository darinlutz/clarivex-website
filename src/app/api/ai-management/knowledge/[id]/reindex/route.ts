import { NextResponse } from 'next/server';
import { adminRoute, errorResponse, UUID } from '@/lib/ai/routeHelpers';
import { audit } from '@/lib/ai/settings';
import { indexDocument } from '@/lib/knowledge/knowledge';

// Re-chunks and re-embeds one document with the active model (also the retry for a failed one)
export async function POST(_request: Request, ctx: RouteContext<'/api/ai-management/knowledge/[id]/reindex'>) {
  const auth = await adminRoute({ ai: true, rate: { name: 'knowledge-write', perMinute: 20 } });
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'No such document' }, { status: 404 });
  try {
    const document = await indexDocument(id, auth.user.id);
    await audit(auth.user.id, 'knowledge.reindexOne', id, { status: document.status });
    return NextResponse.json({ document });
  } catch (error) {
    return errorResponse(error, 'Failed to reindex the document');
  }
}
