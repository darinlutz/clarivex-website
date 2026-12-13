import { NextResponse } from 'next/server';
import { requireAdmin, requireAi } from '../adminAccess';
import { isRateLimited, MINUTE } from '../rateLimit';
import { getCurrentUser } from '../session';
import type { User } from '../users';
import { MemoryApiError } from '../memory/memoryClient';
import { KnowledgeError } from '../knowledge/knowledge';
import { AiGatewayError } from './gateway';
import { GatewayError } from './localGateway';
import { StaleConfigError } from './settings';

// Every AI Management route starts here (docs/ai-management.md, Security): an Admin's session, checked on the server
// (requireAdmin: 401/403 otherwise), routes that run a model also refuse while the Admin page's AI lockdown is on
// (requireAi), each user's requests are rate limited per route (in Postgres, so across instances), and bodies are
// read with a size cap. Errors come back as { error } without stack traces, keys or upstream detail.

export type AdminContext = { user: User };

export async function adminRoute(options: { ai?: boolean; rate?: { name: string; perMinute: number } } = {}): Promise<AdminContext | NextResponse> {
  const denied = options.ai ? await requireAi() : await requireAdmin();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Log in to use this feature' }, { status: 401 });
  if (options.rate) {
    try {
      if (await isRateLimited([{ key: `ai-management:${options.rate.name}:u${user.id}`, limit: options.rate.perMinute, windowMs: MINUTE }])) {
        return NextResponse.json({ error: 'Too many requests. Please wait a moment.' }, { status: 429 });
      }
    } catch (error) {
      console.error('Rate limit check failed:', error);
      return NextResponse.json({ error: 'Please try again shortly' }, { status: 503 });
    }
  }
  return { user };
}

export class BodyError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export async function readJson(request: Request, maxBytes = 256 * 1024): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new BodyError(413, 'Request too large');
  const reader = request.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new BodyError(413, 'Request too large');
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new BodyError(400, 'The request body must be a JSON object');
}

export function errorResponse(error: unknown, fallback = 'Something went wrong'): NextResponse {
  if (error instanceof GatewayError && error.type?.startsWith('image')) return NextResponse.json({ error: error.message }, { status: error.status ?? 502 });
  if (error instanceof BodyError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof StaleConfigError) return NextResponse.json({ error: 'Someone else saved the settings first. Reload to see their changes.', currentVersion: error.current }, { status: 409 });
  if (error instanceof KnowledgeError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof MemoryApiError) {
    const status = error.status === 401 || error.status === 403 ? 502 : error.status;
    const hint = error.status === 401 ? ' (check MEMORY_API_KEY)' : error.status === 403 ? ' (the Clarivex key isn’t granted this)' : '';
    return NextResponse.json({ error: `Memory Service: ${error.message}${hint}`, code: error.code }, { status: status >= 400 && status < 600 ? status : 502 });
  }
  if (error instanceof AiGatewayError) {
    const status = error.category === 'lockedDown' ? 503 : error.category === 'featureDisabled' || error.category === 'modelNotPermitted' ? 409 : 502;
    return NextResponse.json({ error: error.message, category: error.category, requestId: error.requestId }, { status });
  }
  console.error(fallback, error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function params(request: Request) {
  const u = new URL(request.url).searchParams;
  return {
    str: (k: string, max = 200) => {
      const v = u.get(k);
      return v && v.length <= max ? v : undefined;
    },
    num: (k: string) => {
      const v = u.get(k);
      const n = v === null || v === '' ? NaN : Number(v);
      return Number.isFinite(n) ? n : undefined;
    },
    bool: (k: string) => (u.get(k) === 'true' ? true : u.get(k) === 'false' ? false : undefined),
  };
}
