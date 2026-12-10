import { NextResponse } from 'next/server';
import { adminRoute, errorResponse, readJson, UUID } from '@/lib/ai/routeHelpers';
import { audit } from '@/lib/ai/settings';
import { memoryApi } from '@/lib/memory/memoryClient';

const notFound = () => NextResponse.json({ error: 'No such memory' }, { status: 404 });

// GET: one memory with its history; PATCH: change it (expectedVersion: a stale edit is refused with 409);
// DELETE: delete it (?permanent=true for a permanent, tombstoned deletion; RacingCoach removes its embeddings and
// queues its Mem0 copy for deletion either way, so it's gone from retrieval at once)
export async function GET(_request: Request, ctx: RouteContext<'/api/ai-management/memory/[id]'>) {
  const auth = await adminRoute({ rate: { name: 'memory', perMinute: 120 } });
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return notFound();
  try {
    const [one, history] = await Promise.all([memoryApi.get(id), memoryApi.history(id).catch(() => null)]);
    return NextResponse.json({ ...one, history }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Failed to load the memory');
  }
}

export async function PATCH(request: Request, ctx: RouteContext<'/api/ai-management/memory/[id]'>) {
  const auth = await adminRoute({ rate: { name: 'memory-write', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return notFound();
  try {
    const b = await readJson(request, 32 * 1024);
    const expectedVersion = Number(b.expectedVersion);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return NextResponse.json({ error: 'expectedVersion is required' }, { status: 400 });
    const patch: Parameters<typeof memoryApi.update>[1] = { expectedVersion, reason: 'Edited in Clarivex AI Management' };
    if (typeof b.content === 'string') {
      if (!b.content.trim() || b.content.length > 10_000) return NextResponse.json({ error: 'The memory can’t be empty or over 10,000 characters' }, { status: 400 });
      patch.content = b.content.trim();
    }
    if (typeof b.title === 'string') patch.title = b.title.trim().slice(0, 200);
    if (Number.isInteger(b.importance)) patch.importance = Math.min(10, Math.max(1, b.importance as number));
    if (typeof b.isPinned === 'boolean') patch.isPinned = b.isPinned;
    if (b.expiresAt === null) patch.expiresAt = null;
    else if (typeof b.expiresAt === 'string' && !Number.isNaN(new Date(b.expiresAt).getTime())) patch.expiresAt = new Date(b.expiresAt).toISOString();
    const result = await memoryApi.update(id, patch);
    await audit(auth.user.id, 'memory.update', id, { fields: Object.keys(patch).filter((k) => k !== 'expectedVersion' && k !== 'reason') });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error, 'Failed to update the memory');
  }
}

export async function DELETE(request: Request, ctx: RouteContext<'/api/ai-management/memory/[id]'>) {
  const auth = await adminRoute({ rate: { name: 'memory-write', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return notFound();
  try {
    const permanent = new URL(request.url).searchParams.get('permanent') === 'true';
    await memoryApi.remove(id, permanent, permanent ? 'Permanently deleted in Clarivex AI Management' : 'Deleted in Clarivex AI Management');
    await audit(auth.user.id, permanent ? 'memory.deletePermanent' : 'memory.delete', id, {});
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error, 'Failed to delete the memory');
  }
}
