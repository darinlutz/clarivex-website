import { NextResponse } from 'next/server';
import { activityFacets, activityFilters, listActivity } from '@/lib/ai/activity';
import { adminRoute, errorResponse } from '@/lib/ai/routeHelpers';

// The Activity Log tab: filtered, sorted pages with summary figures (Admins only)
export async function GET(request: Request) {
  const auth = await adminRoute({ rate: { name: 'activity', perMinute: 120 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const [page, facets] = await Promise.all([listActivity(activityFilters(request)), activityFacets()]);
    return NextResponse.json({ ...page, facets }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Failed to load the activity log');
  }
}
