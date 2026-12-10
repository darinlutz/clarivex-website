import { NextResponse } from 'next/server';
import { activityCsv, activityFilters } from '@/lib/ai/activity';
import { adminRoute, errorResponse } from '@/lib/ai/routeHelpers';
import { audit } from '@/lib/ai/settings';

// The filtered activity log as CSV (up to 50,000 rows). Costs are list-price estimates, as its last column says.
export async function GET(request: Request) {
  const auth = await adminRoute({ rate: { name: 'activity-export', perMinute: 10 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const csv = await activityCsv(activityFilters(request));
    await audit(auth.user.id, 'activity.export', null, { rows: csv.split('\n').length - 2 });
    return new NextResponse(csv, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="clarivex-ai-activity-${new Date().toISOString().slice(0, 10)}.csv"`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    return errorResponse(error, 'Failed to export the activity log');
  }
}
