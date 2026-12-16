import { NextResponse } from 'next/server';
import { completePrintJob, isPrintAgentRequest } from '@/lib/printJobs';

// Called by the print agent on the owner's Mac (scripts/print-agent.mjs)
// after it has tried to print a claimed job.
// POST { id: number, ok: boolean, error?: string }
export async function POST(request: Request) {
  if (!process.env.PRINT_AGENT_SECRET) {
    return NextResponse.json({ error: 'PRINT_AGENT_SECRET is not configured' }, { status: 500 });
  }
  if (!isPrintAgentRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json().catch(() => ({}));
    const id = Number(body.id);
    if (!Number.isInteger(id) || typeof body.ok !== 'boolean') {
      return NextResponse.json({ error: 'id (integer) and ok (boolean) are required' }, { status: 400 });
    }
    const error = typeof body.error === 'string' ? body.error : null;
    if (!(await completePrintJob(id, body.ok, error))) {
      return NextResponse.json({ error: 'No print job in progress with that id' }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Print job complete error:', error);
    return NextResponse.json({ error: 'Failed to record the print result' }, { status: 500 });
  }
}
