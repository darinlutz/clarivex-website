import { NextResponse } from 'next/server';
import { isAllowedMemoryNamespace } from '@/lib/ai/config';
import { adminRoute, errorResponse, params, readJson } from '@/lib/ai/routeHelpers';
import { audit, currentAiConfig } from '@/lib/ai/settings';
import { memoryApi } from '@/lib/memory/memoryClient';

// GET: a page of memories from the shared Memory Service (?q, ?namespace, ?category, ?sort, ?direction, ?limit,
// ?offset), only in namespaces Clarivex's key is granted. POST: a memory written by hand.
export async function GET(request: Request) {
  const auth = await adminRoute({ rate: { name: 'memory', perMinute: 120 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const p = params(request);
    const namespace = p.str('namespace', 300);
    const category = p.str('category', 60);
    const sort = p.str('sort', 20);
    return NextResponse.json(
      await memoryApi.list({
        q: p.str('q', 500),
        namespace: namespace && isAllowedMemoryNamespace(namespace) ? [namespace] : undefined,
        category: category ? [category] : undefined,
        sort: sort && ['created', 'updated', 'accessed', 'importance', 'title'].includes(sort) ? sort : 'updated',
        direction: p.str('direction') === 'asc' ? 'asc' : 'desc',
        limit: Math.min(200, Math.max(1, p.num('limit') ?? 25)),
        offset: Math.max(0, p.num('offset') ?? 0),
      }),
      { headers: { 'cache-control': 'no-store' } }
    );
  } catch (error) {
    return errorResponse(error, 'Failed to load memories');
  }
}

export async function POST(request: Request) {
  const auth = await adminRoute({ rate: { name: 'memory-write', perMinute: 30 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const b = await readJson(request, 32 * 1024);
    const config = await currentAiConfig();
    const content = typeof b.content === 'string' ? b.content.trim() : '';
    if (!content || content.length > 10_000) return NextResponse.json({ error: 'Write the memory (up to 10,000 characters)' }, { status: 400 });
    const namespace = isAllowedMemoryNamespace(b.namespace) ? b.namespace : config.memory.writeNamespace;
    const expiresAt =
      typeof b.expiresAt === 'string' && !Number.isNaN(new Date(b.expiresAt).getTime())
        ? new Date(b.expiresAt).toISOString()
        : config.memory.retentionDays > 0
          ? new Date(Date.now() + config.memory.retentionDays * 86_400_000).toISOString()
          : null;
    const created = await memoryApi.create({
      sourceEmail: auth.user.emailAddress,
      content,
      title: typeof b.title === 'string' && b.title.trim() ? b.title.trim().slice(0, 200) : undefined,
      namespace,
      category: typeof b.category === 'string' && b.category ? b.category.slice(0, 60) : undefined,
      importance: Number.isInteger(b.importance) ? Math.min(10, Math.max(1, b.importance as number)) : undefined,
      isPinned: b.isPinned === true ? true : undefined,
      expiresAt,
    });
    await audit(auth.user.id, 'memory.create', created.memory.id, { via: 'memoryManager', namespace, duplicate: !!created.duplicate });
    return NextResponse.json(created, { status: created.duplicate ? 200 : 201 });
  } catch (error) {
    return errorResponse(error, 'Failed to create the memory');
  }
}
