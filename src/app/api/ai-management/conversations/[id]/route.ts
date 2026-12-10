import { NextResponse } from 'next/server';
import { isModelFor, isProvider } from '@/lib/ai/catalog';
import { adminRoute, errorResponse, readJson } from '@/lib/ai/routeHelpers';
import { ChatNotFoundError, deleteConversation, getConversation, updateConversation } from '@/lib/chat/store';

const notFound = () => NextResponse.json({ error: 'Unknown conversation' }, { status: 404 });

export async function GET(_request: Request, ctx: RouteContext<'/api/ai-management/conversations/[id]'>) {
  const auth = await adminRoute({ rate: { name: 'conversations', perMinute: 120 } });
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json(await getConversation(auth.user.id, (await ctx.params).id), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return error instanceof ChatNotFoundError ? notFound() : errorResponse(error, 'Failed to load the conversation');
  }
}

// Rename, archive or unarchive, system instructions, model, and the memory and knowledge switches
export async function PATCH(request: Request, ctx: RouteContext<'/api/ai-management/conversations/[id]'>) {
  const auth = await adminRoute({ rate: { name: 'conversations-write', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const b = await readJson(request, 32 * 1024);
    const m = b.model === null ? null : ((b.model ?? undefined) as Record<string, unknown> | undefined);
    const model = m === undefined ? undefined : m === null ? null : isProvider(m.provider) && isModelFor(m.provider, m.model) ? { provider: m.provider, model: m.model } : undefined;
    const conversation = await updateConversation(auth.user.id, (await ctx.params).id, {
      title: typeof b.title === 'string' ? b.title : undefined,
      systemInstructions: typeof b.systemInstructions === 'string' ? b.systemInstructions : undefined,
      model,
      useMemory: typeof b.useMemory === 'boolean' ? b.useMemory : undefined,
      saveMemories: typeof b.saveMemories === 'boolean' ? b.saveMemories : undefined,
      useKnowledge: typeof b.useKnowledge === 'boolean' ? b.useKnowledge : undefined,
      archived: typeof b.archived === 'boolean' ? b.archived : undefined,
    });
    return NextResponse.json({ conversation });
  } catch (error) {
    return error instanceof ChatNotFoundError ? notFound() : errorResponse(error, 'Failed to update the conversation');
  }
}

export async function DELETE(_request: Request, ctx: RouteContext<'/api/ai-management/conversations/[id]'>) {
  const auth = await adminRoute({ rate: { name: 'conversations-write', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    await deleteConversation(auth.user.id, (await ctx.params).id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return error instanceof ChatNotFoundError ? notFound() : errorResponse(error, 'Failed to delete the conversation');
  }
}
