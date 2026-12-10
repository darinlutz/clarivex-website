import { NextResponse } from 'next/server';
import { aiStatus } from '@/lib/ai/status';
import { adminRoute, errorResponse, params } from '@/lib/ai/routeHelpers';

// The Overview tab's figures and service health (Admins only). ?force=true checks the local gateway and the Memory
// Service now rather than using their last answer.
export async function GET(request: Request) {
  const auth = await adminRoute({ rate: { name: 'overview', perMinute: 60 } });
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json(await aiStatus({ force: params(request).bool('force') === true }), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Failed to load the AI overview');
  }
}
