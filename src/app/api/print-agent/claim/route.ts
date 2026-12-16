import { NextResponse } from 'next/server';
import { claimNextPrintJob, isPrintAgentRequest } from '@/lib/printJobs';

// Called by the print agent on the owner's Mac (scripts/print-agent.mjs).
// POST: hands over the next queued job ({ job: { id, text } }) or { job: null }.
export async function POST(request: Request) {
  if (!process.env.PRINT_AGENT_SECRET) {
    return NextResponse.json({ error: 'PRINT_AGENT_SECRET is not configured' }, { status: 500 });
  }
  if (!isPrintAgentRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const job = await claimNextPrintJob();
    return NextResponse.json({ job: job ? { id: job.id, text: job.text } : null });
  } catch (error) {
    console.error('Print job claim error:', error);
    return NextResponse.json({ error: 'Failed to claim a print job' }, { status: 500 });
  }
}
