import { NextResponse } from 'next/server';
import { adminRoute, errorResponse } from '@/lib/ai/routeHelpers';
import { recentAudit } from '@/lib/ai/settings';

// The latest settings changes and destructive actions (Admins only)
export async function GET() {
  const auth = await adminRoute();
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json({ items: await recentAudit(100) }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Failed to load the audit log');
  }
}
