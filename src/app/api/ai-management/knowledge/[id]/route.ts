import { NextResponse } from 'next/server';
import { adminRoute, errorResponse, UUID } from '@/lib/ai/routeHelpers';
import { deleteDocument, documentChunks, getDocument } from '@/lib/knowledge/knowledge';

const notFound = () => NextResponse.json({ error: 'No such document' }, { status: 404 });

// GET: a document with its chunks; DELETE: the document and every chunk and vector of it
export async function GET(_request: Request, ctx: RouteContext<'/api/ai-management/knowledge/[id]'>) {
  const auth = await adminRoute({ rate: { name: 'knowledge', perMinute: 120 } });
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return notFound();
  try {
    const [document, chunks] = await Promise.all([getDocument(id), documentChunks(id)]);
    return NextResponse.json({ document, chunks }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Failed to load the document');
  }
}

export async function DELETE(_request: Request, ctx: RouteContext<'/api/ai-management/knowledge/[id]'>) {
  const auth = await adminRoute({ rate: { name: 'knowledge-write', perMinute: 30 } });
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return notFound();
  try {
    await deleteDocument(id, auth.user.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error, 'Failed to delete the document');
  }
}
