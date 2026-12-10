import { NextResponse } from 'next/server';
import { adminRoute, errorResponse } from '@/lib/ai/routeHelpers';
import { reindexStale } from '@/lib/knowledge/knowledge';

// The controlled migration after an embedding model change, and the retry of failed documents: a batch at a time
// (the page calls again while `remaining` is above 0)
export async function POST() {
  const auth = await adminRoute({ ai: true, rate: { name: 'knowledge-reindex', perMinute: 10 } });
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json(await reindexStale(auth.user.id, 10));
  } catch (error) {
    return errorResponse(error, 'Reindexing failed');
  }
}
