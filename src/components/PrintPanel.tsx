'use client';

import { useCallback, useEffect, useState } from 'react';
import type { PrintJob, PrintJobStatus } from '@/lib/printJobs';
import { PRINT_JOB_QUEUED_EVENT } from './WeeklyTasksPanel';

const STATUS_STYLES: Record<PrintJobStatus, { label: string; className: string }> = {
  queued: { label: 'Waiting for printer', className: 'bg-amber-100 text-amber-700' },
  printing: { label: 'Printing', className: 'bg-powder-100 text-powder-700' },
  printed: { label: 'Printed', className: 'bg-green-100 text-green-700' },
  failed: { label: 'Failed', className: 'bg-red-100 text-red-700' },
};

// The Admin page's Print panel: queues text for the print agent on the
// owner's Mac (src/lib/printJobs.ts, scripts/print-agent.mjs) and shows how
// recent jobs went.
export default function PrintPanel({ initialJobs }: { initialJobs: PrintJob[] }) {
  const [text, setText] = useState('');
  const [jobs, setJobs] = useState(initialJobs);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/print', { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      setJobs(data.jobs);
    } catch {
      // Keep showing the last list; the next poll tries again
    }
  }, []);

  // Jobs queued elsewhere on the page (the Weekly Tasks panel's Print button)
  useEffect(() => {
    const onQueued = (event: Event) => {
      const job = (event as CustomEvent<PrintJob>).detail;
      if (job) setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)].slice(0, 10));
    };
    window.addEventListener(PRINT_JOB_QUEUED_EVENT, onQueued);
    return () => window.removeEventListener(PRINT_JOB_QUEUED_EVENT, onQueued);
  }, []);

  // While a job is still waiting or printing, check on it every few seconds
  const pending = jobs.some((job) => job.status === 'queued' || job.status === 'printing');
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [pending, refresh]);

  const print = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    setSending(true);
    setError('');
    try {
      const response = await fetch('/api/admin/print', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Failed to send to the printer');
      setText('');
      setJobs((current) => [data.job, ...current].slice(0, 10));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send to the printer');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-xl border-2 border-slate-200 bg-slate-50 p-6 sm:p-8">
      <h2 className="text-2xl font-bold text-dark-blue">Print at Home</h2>
      <p className="text-slate-600 mt-1 mb-4">
        Sends text to the home printer through the print agent on the Mac.
      </p>

      <form onSubmit={print}>
        <label htmlFor="print-text" className="sr-only">
          Text to print
        </label>
        <textarea
          id="print-text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={5}
          maxLength={10000}
          placeholder="Type what you want to print..."
          className="w-full px-4 py-3 rounded-lg border border-slate-300 bg-white text-dark-blue focus:outline-none focus:ring-2 focus:ring-powder-500"
        />
        <button
          type="submit"
          disabled={sending || !text.trim()}
          className="mt-3 w-full px-6 py-3 rounded-lg font-bold text-white bg-gradient-to-r from-powder-500 to-powder-600 hover:shadow-lg transition-all disabled:opacity-60"
        >
          {sending ? 'Sending...' : 'Print'}
        </button>
      </form>

      {error && <p className="mt-4 p-3 rounded-lg bg-red-100 border border-red-300 text-red-700 text-sm">{error}</p>}

      {jobs.length > 0 && (
        <div className="mt-6">
          <h3 className="text-sm font-semibold text-slate-700 mb-2">Recent print jobs</h3>
          <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
            {jobs.map((job) => {
              const status = STATUS_STYLES[job.status];
              return (
                <li key={job.id} className="px-4 py-3 text-sm">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-dark-blue truncate min-w-0">{job.text}</p>
                    <span className={`shrink-0 px-2 py-0.5 rounded-full text-xs font-semibold ${status.className}`}>
                      {status.label}
                    </span>
                  </div>
                  <p className="text-slate-500 text-xs mt-1">
                    {new Date(job.createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                  </p>
                  {job.error && <p className="text-red-600 text-xs mt-1">{job.error}</p>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
