'use client';

import type { ReactNode } from 'react';

// Shared building blocks for the AI Management tabs, on the site's palette (powder, dark-blue, slate). Kept together
// because each is a few lines and only these tabs use them.

export const inputClass =
  'w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-dark-blue text-sm focus:outline-none focus:ring-2 focus:ring-powder-500 focus:border-powder-500 disabled:bg-slate-100 disabled:text-slate-500';
export const selectClass = inputClass;
export const buttonClass =
  'inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white bg-gradient-to-r from-powder-500 to-powder-600 hover:from-powder-600 hover:to-powder-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
export const secondaryButtonClass =
  'inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-slate-300 bg-white text-dark-blue hover:border-powder-500 hover:text-powder-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
export const dangerButtonClass =
  'inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-red-300 bg-white text-red-700 hover:bg-red-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

export function Card({ title, description, actions, children, className = '' }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`bg-white rounded-xl border border-slate-200 shadow-sm ${className}`}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-slate-100">
          <div className="min-w-0">
            {title && <h2 className="text-base font-semibold text-dark-blue">{title}</h2>}
            {description && <p className="text-xs text-slate-500 mt-0.5">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone = 'default' }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'default' | 'good' | 'warn' | 'bad' }) {
  const tones = { default: 'text-dark-blue', good: 'text-emerald-700', warn: 'text-amber-700', bad: 'text-red-700' };
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 min-w-0">
      <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 truncate">{label}</div>
      <div className={`text-lg font-semibold tabular-nums truncate ${tones[tone]}`}>{value}</div>
      {hint && <div className="text-[11px] text-slate-500 truncate">{hint}</div>}
    </div>
  );
}

export type Health = 'ok' | 'warn' | 'bad' | 'off' | 'unknown';

export function StatusPill({ status, children }: { status: Health; children: ReactNode }) {
  const styles: Record<Health, string> = {
    ok: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    warn: 'bg-amber-50 text-amber-800 border-amber-200',
    bad: 'bg-red-50 text-red-700 border-red-200',
    off: 'bg-slate-100 text-slate-600 border-slate-200',
    unknown: 'bg-slate-50 text-slate-500 border-slate-200',
  };
  const dots: Record<Health, string> = { ok: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500', off: 'bg-slate-400', unknown: 'bg-slate-300' };
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-xs font-medium whitespace-nowrap ${styles[status]}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${dots[status]}`} />
      {children}
    </span>
  );
}

export function Badge({ children, tone = 'slate' }: { children: ReactNode; tone?: 'slate' | 'blue' | 'green' | 'amber' | 'red' | 'violet' }) {
  const tones = {
    slate: 'bg-slate-100 text-slate-700',
    blue: 'bg-powder-100 text-powder-800',
    green: 'bg-emerald-100 text-emerald-800',
    amber: 'bg-amber-100 text-amber-800',
    red: 'bg-red-100 text-red-700',
    violet: 'bg-violet-100 text-violet-800',
  };
  return <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap ${tones[tone]}`}>{children}</span>;
}

export function Toggle({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode; disabled?: boolean }) {
  return (
    <label className={`flex items-start gap-3 ${disabled ? 'opacity-60' : 'cursor-pointer'}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${checked ? 'bg-powder-600' : 'bg-slate-300'}`}
      >
        <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-4' : 'translate-x-0.5'}`} />
      </button>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-dark-blue">{label}</span>
        {description && <span className="block text-xs text-slate-500">{description}</span>}
      </span>
    </label>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="block text-xs font-medium text-slate-600 mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-slate-500 mt-1">{hint}</span>}
    </label>
  );
}

export function Message({ message }: { message: { ok: boolean; text: string } | null }) {
  if (!message) return null;
  return (
    <p role="status" className={`text-sm rounded-lg px-3 py-2 border ${message.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
      {message.text}
    </p>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-slate-500 py-6 text-center">{children}</p>;
}

// ---- Formatting ----

export const fmtNum = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString());
export const fmtMs = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n < 1_000 ? `${Math.round(n)} ms` : `${(n / 1_000).toFixed(n < 10_000 ? 2 : 1)} s`);
export function fmtUsd(n: number | null | undefined, precise = false) {
  if (n === null || n === undefined) return '—';
  if (n === 0) return '$0.00';
  if (n < 0.01 || precise) return `$${n.toFixed(n < 0.0001 ? 6 : 4)}`;
  return `$${n.toFixed(2)}`;
}
export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
export function timeAgo(iso: string | null | undefined) {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
}
export const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

// fetch that returns JSON or throws the route's { error }
export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { ...(init?.body && !(init.body instanceof FormData) ? { 'content-type': 'application/json' } : {}), ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error((data as { error?: string }).error ?? `Request failed (${response.status})`), { status: response.status, data });
  return data as T;
}
