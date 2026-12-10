import { NextResponse } from 'next/server';
import { adminRoute, errorResponse, params } from '@/lib/ai/routeHelpers';
import { ChatNotFoundError, conversationMarkdown, getConversation } from '@/lib/chat/store';

// A conversation as Markdown (?format=md, the default) or JSON
export async function GET(request: Request, ctx: RouteContext<'/api/ai-management/conversations/[id]/export'>) {
  const auth = await adminRoute({ rate: { name: 'conversations', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const { conversation, messages } = await getConversation(auth.user.id, (await ctx.params).id);
    const json = params(request).str('format') === 'json';
    const name = conversation.title.replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'conversation';
    const body = json ? JSON.stringify({ conversation, messages }, null, 2) : conversationMarkdown(conversation, messages);
    return new NextResponse(body, {
      headers: {
        'content-type': json ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
        'content-disposition': `attachment; filename="${name}.${json ? 'json' : 'md'}"`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    return error instanceof ChatNotFoundError ? NextResponse.json({ error: 'Unknown conversation' }, { status: 404 }) : errorResponse(error, 'Failed to export the conversation');
  }
}
