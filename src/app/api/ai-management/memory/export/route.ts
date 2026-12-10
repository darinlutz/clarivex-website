import { NextResponse } from 'next/server';
import { adminRoute, errorResponse } from '@/lib/ai/routeHelpers';
import { audit } from '@/lib/ai/settings';
import { memoryApi, type Memory } from '@/lib/memory/memoryClient';

// Every memory Clarivex may read, as JSON (up to 5,000)
export async function GET() {
  const auth = await adminRoute({ rate: { name: 'memory-export', perMinute: 5 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const items: Memory[] = [];
    for (let offset = 0; offset < 5_000; offset += 200) {
      const page = await memoryApi.list({ sort: 'created', direction: 'asc', limit: 200, offset });
      items.push(...page.items);
      if (page.items.length < 200) break;
    }
    await audit(auth.user.id, 'memory.export', null, { count: items.length });
    return new NextResponse(JSON.stringify({ exportedAt: new Date().toISOString(), source: 'Clarivex Memory Service', count: items.length, memories: items }, null, 2), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="clarivex-memories-${new Date().toISOString().slice(0, 10)}.json"`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    return errorResponse(error, 'Memory export failed');
  }
}
