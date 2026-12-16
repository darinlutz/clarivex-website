import { NextResponse } from 'next/server';
import { isModelFor, isProvider } from '@/lib/ai/catalog';
import { adminRoute, errorResponse, readJson, UUID } from '@/lib/ai/routeHelpers';
import { runChatTurn, type ChatEvent, type ChatTurn } from '@/lib/chat/runChat';
import { ChatNotFoundError } from '@/lib/chat/store';

// One AI Chat turn, streamed back as NDJSON (one ChatEvent per line) so tokens appear as they arrive. Closing the
// request (the page's Stop button) aborts the model call. Admins only, and refused while the AI lockdown is on.
//
// Body: { conversationId | null (temporary), message, attachments?: [{ name, type, size, text }], editSeq?, regenerate?,
//         history? and options? (temporary chats only) }
const MAX_MESSAGE = 100_000;
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_TEXT = 500_000;

export async function POST(request: Request) {
  const auth = await adminRoute({ ai: true, rate: { name: 'chat', perMinute: 30 } });
  if (auth instanceof NextResponse) return auth;
  let turn: Omit<ChatTurn, 'signal' | 'emit'>;
  try {
    const b = await readJson(request, 3 * 1024 * 1024);
    const conversationId = b.conversationId === null || b.conversationId === undefined ? null : String(b.conversationId);
    if (conversationId !== null && !UUID.test(conversationId)) return NextResponse.json({ error: 'Unknown conversation' }, { status: 404 });
    const regenerate = b.regenerate === true;
    const message = typeof b.message === 'string' ? b.message : '';
    if (!regenerate && (!message.trim() || message.length > MAX_MESSAGE)) return NextResponse.json({ error: 'Write a message (up to 100,000 characters)' }, { status: 400 });
    const rawAttachments = Array.isArray(b.attachments) ? b.attachments.slice(0, MAX_ATTACHMENTS) : [];
    const attachments = rawAttachments.flatMap((a) => {
      const x = a as Record<string, unknown>;
      return typeof x?.name === 'string' && typeof x.text === 'string' ? [{ name: x.name.slice(0, 200), type: typeof x.type === 'string' ? x.type.slice(0, 100) : '', size: Number(x.size) || x.text.length, text: x.text.slice(0, MAX_ATTACHMENT_TEXT) }] : [];
    });
    const history = Array.isArray(b.history)
      ? b.history.flatMap((h) => {
          const x = h as Record<string, unknown>;
          return (x?.role === 'user' || x?.role === 'assistant') && typeof x.content === 'string' ? [{ role: x.role as 'user' | 'assistant', content: x.content }] : [];
        })
      : undefined;
    const o = (b.options ?? {}) as Record<string, unknown>;
    const m = (o.model ?? null) as Record<string, unknown> | null;
    turn = {
      userId: auth.user.id,
      userEmail: auth.user.emailAddress,
      conversationId,
      message,
      attachments,
      history: conversationId === null ? history : undefined,
      options:
        conversationId === null
          ? {
              useMemory: o.useMemory !== false,
              useKnowledge: o.useKnowledge !== false,
              systemInstructions: typeof o.systemInstructions === 'string' ? o.systemInstructions : '',
              model: m && isProvider(m.provider) && isModelFor(m.provider, m.model) ? { provider: m.provider, model: m.model } : null,
            }
          : undefined,
      editSeq: Number.isInteger(b.editSeq) && (b.editSeq as number) > 0 ? (b.editSeq as number) : null,
      regenerate,
    };
  } catch (error) {
    return errorResponse(error, 'Bad chat request');
  }

  const encoder = new TextEncoder();
  const abort = new AbortController();
  request.signal.addEventListener('abort', () => abort.abort());
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: ChatEvent) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // the page went away
        }
      };
      try {
        await runChatTurn({ ...turn, signal: abort.signal, emit });
      } catch (error) {
        const message = error instanceof ChatNotFoundError ? 'Unknown conversation' : (error as Error).message || 'The chat failed';
        if (!(error instanceof ChatNotFoundError)) console.error('AI Chat failed:', error);
        emit({ type: 'error', message, category: error instanceof ChatNotFoundError ? 'notFound' : 'unknown' });
      } finally {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' } });
}
