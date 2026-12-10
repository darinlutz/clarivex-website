import { NextResponse } from 'next/server';
import { findDuplicates } from '@/lib/ai/contextRules';
import { adminRoute, errorResponse, params } from '@/lib/ai/routeHelpers';
import { currentAiConfig } from '@/lib/ai/settings';
import { memoryApi, type Memory } from '@/lib/memory/memoryClient';

// Likely duplicates among the latest 600 memories: pairs whose wording overlaps at or above the threshold
// (?threshold, else the Memory settings'). Text overlap only, no model call and no cost.
export async function GET(request: Request) {
  const auth = await adminRoute({ rate: { name: 'memory-duplicates', perMinute: 10 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const config = await currentAiConfig();
    const t = params(request).num('threshold');
    const threshold = t !== undefined ? Math.min(1, Math.max(0.3, t)) : config.memory.duplicateThreshold;
    const items: Memory[] = [];
    for (let offset = 0; offset < 600; offset += 200) {
      const page = await memoryApi.list({ sort: 'updated', direction: 'desc', limit: 200, offset });
      items.push(...page.items);
      if (page.items.length < 200) break;
    }
    const pairs = findDuplicates(items, threshold);
    return NextResponse.json({ threshold, scanned: items.length, pairs: pairs.map((p) => ({ similarity: p.similarity, a: p.a, b: p.b })) });
  } catch (error) {
    return errorResponse(error, 'Duplicate detection failed');
  }
}
