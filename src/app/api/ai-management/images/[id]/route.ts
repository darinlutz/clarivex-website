import { NextResponse } from 'next/server';
import { checkImageJob } from '@/lib/ai/gateway';
import { adminRoute, errorResponse } from '@/lib/ai/routeHelpers';

type Context = { params: Promise<{ id: string }> };

async function jobResponse(context: Context, method: 'GET' | 'DELETE') {
  const auth = await adminRoute({ ai: method === 'GET', rate: { name: `image-job-${method}`, perMinute: method === 'GET' ? 120 : 20 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const { id } = await context.params;
    const result = await checkImageJob(id, auth.user.id, method);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Could not contact the Mac image service.');
  }
}

export function GET(_request: Request, context: Context) {
  return jobResponse(context, 'GET');
}

export function DELETE(_request: Request, context: Context) {
  return jobResponse(context, 'DELETE');
}
