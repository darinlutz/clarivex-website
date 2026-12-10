import { NextResponse } from 'next/server';
import { isModelFor, isProvider } from '@/lib/ai/catalog';
import { adminRoute, errorResponse, params, readJson } from '@/lib/ai/routeHelpers';
import { createConversation, listConversations } from '@/lib/chat/store';

// GET: the signed-in Admin's conversations (?q= searches titles and messages, ?archived=true the archive); POST: a new one
export async function GET(request: Request) {
  const auth = await adminRoute({ rate: { name: 'conversations', perMinute: 120 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const p = params(request);
    return NextResponse.json({ items: await listConversations(auth.user.id, { q: p.str('q', 100), archived: p.bool('archived') }) }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Failed to load conversations');
  }
}

export async function POST(request: Request) {
  const auth = await adminRoute({ rate: { name: 'conversations-write', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const b = await readJson(request, 32 * 1024);
    const m = (b.model ?? null) as Record<string, unknown> | null;
    const conversation = await createConversation(auth.user.id, {
      title: typeof b.title === 'string' ? b.title : undefined,
      systemInstructions: typeof b.systemInstructions === 'string' ? b.systemInstructions : undefined,
      model: m && isProvider(m.provider) && isModelFor(m.provider, m.model) ? { provider: m.provider, model: m.model } : null,
      useMemory: typeof b.useMemory === 'boolean' ? b.useMemory : undefined,
      saveMemories: typeof b.saveMemories === 'boolean' ? b.saveMemories : undefined,
      useKnowledge: typeof b.useKnowledge === 'boolean' ? b.useKnowledge : undefined,
    });
    return NextResponse.json({ conversation }, { status: 201 });
  } catch (error) {
    return errorResponse(error, 'Failed to create the conversation');
  }
}
