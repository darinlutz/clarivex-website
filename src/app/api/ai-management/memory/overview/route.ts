import { NextResponse } from 'next/server';
import { adminRoute, errorResponse } from '@/lib/ai/routeHelpers';
import { currentAiConfig } from '@/lib/ai/settings';
import { memoryApi, memoryConfigured, memorySetup } from '@/lib/memory/memoryClient';

// The Memory Manager's overview: the service's health, the namespaces and categories Clarivex may read, the total,
// and the latest memories; category and source counts are of the latest 200 (said on the page)
export async function GET() {
  const auth = await adminRoute({ rate: { name: 'memory', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  const config = await currentAiConfig();
  if (!memoryConfigured()) return NextResponse.json({ configured: false, setup: memorySetup(), settings: config.memory });
  try {
    const [health, namespaces, categories, latest, updated] = await Promise.all([
      memoryApi.health(),
      memoryApi.namespaces(),
      memoryApi.categories(),
      memoryApi.list({ sort: 'created', direction: 'desc', limit: 200 }),
      memoryApi.list({ sort: 'updated', direction: 'desc', limit: 8 }),
    ]);
    const count = (key: (m: (typeof latest.items)[number]) => string) => {
      const out: Record<string, number> = {};
      for (const m of latest.items) out[key(m)] = (out[key(m)] ?? 0) + 1;
      return Object.entries(out).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
    };
    return NextResponse.json(
      {
        configured: true,
        setup: memorySetup(),
        settings: config.memory,
        health,
        namespaces: namespaces.namespaces,
        categories: categories.categories,
        total: latest.total,
        sampled: latest.items.length,
        byCategory: count((m) => m.categoryName),
        bySource: count((m) => m.sourceApplication),
        byNamespace: count((m) => m.namespacePath),
        recentlyCreated: latest.items.slice(0, 8),
        recentlyUpdated: updated.items,
      },
      { headers: { 'cache-control': 'no-store' } }
    );
  } catch (error) {
    return errorResponse(error, 'Failed to load the memory overview');
  }
}
