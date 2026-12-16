import { NextResponse } from 'next/server';
import { createPrintJob, listRecentPrintJobs, MAX_PRINT_TEXT_LENGTH } from '@/lib/printJobs';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// The Admin page's Print panel (src/lib/printJobs.ts). Admins only.
// GET: the recent print jobs and their status. POST { text }: queues a job for
// the print agent on the owner's Mac.
async function adminOrDenied() {
  const user = await getCurrentUser();
  if (!user) return { denied: NextResponse.json({ error: 'Log in to use this feature' }, { status: 401 }) };
  if (!isAdmin(user.role)) {
    return { denied: NextResponse.json({ error: 'This feature is not available for your account' }, { status: 403 }) };
  }
  return { user };
}

export async function GET() {
  const { denied } = await adminOrDenied();
  if (denied) return denied;
  try {
    return NextResponse.json({ jobs: await listRecentPrintJobs() });
  } catch (error) {
    console.error('Print jobs read error:', error);
    return NextResponse.json({ error: 'Failed to read the print jobs' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const { denied, user } = await adminOrDenied();
  if (denied) return denied;
  try {
    const body = await request.json().catch(() => ({}));
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) {
      return NextResponse.json({ error: 'Enter something to print' }, { status: 400 });
    }
    if (text.length > MAX_PRINT_TEXT_LENGTH) {
      return NextResponse.json(
        { error: `Keep it under ${MAX_PRINT_TEXT_LENGTH.toLocaleString()} characters` },
        { status: 400 }
      );
    }
    const job = await createPrintJob(text, user.id);
    return NextResponse.json({ job });
  } catch (error) {
    console.error('Print job create error:', error);
    return NextResponse.json({ error: 'Failed to queue the print job' }, { status: 500 });
  }
}
