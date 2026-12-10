'use client';

import { useCallback, useEffect, useState } from 'react';
import { Cloud, Cpu, RefreshCw, ShieldCheck, Stethoscope, Zap } from 'lucide-react';
import type { ConfigResponse, SaveConfig } from './AiManagement';
import { api, Badge, Card, fmtDate, fmtMs, fmtNum, fmtUsd, Message, secondaryButtonClass, Stat, StatusPill, timeAgo, Toggle, type Health } from './primitives';

type Target = { provider: string; model: string; role: string } | null;
type Status = {
  version: number;
  executionMode: 'local' | 'cloud';
  fallbackEnabled: boolean;
  primary: Target;
  fallback: Target;
  local: {
    setup: { gatewayUrl: string | null; endpointSource: string; clientId: string; clientSecretSet: boolean; accessTokenSet: boolean; direct: boolean };
    health: { checkedAt: number; ok: boolean; problem: string | null; latencyMs: number | null; serverId: string | null; agentVersion: string | null; allowedModels: string[]; installedModels: string[]; loadedModels: string[]; activeRequests: number; maxConcurrency: number };
    circuit: { status: string; failures: number };
    inFlight: number;
    lastSuccessAt: string | null;
    lastSuccessModel: string | null;
  };
  cloud: { provider: string; keySet: boolean; check: { ok: boolean; status: number | null; latencyMs: number; message: string; checkedAt: number } | null }[];
  cloudflare: string;
  embedding: { model: string; provider: string; available: boolean };
  memory: { available: boolean; message: string; embeddingModel: string | null; total: number | null; checkedAt: string; setup: { url: string | null; keySet: boolean } };
  stats: {
    today: number; week: number; month: number; local: number; cloud: number; succeeded: number; failed: number; avgMs: number | null;
    inputTokens: number; outputTokens: number; estimatedCloudCostUsd: number; failovers: number; lastLocalSuccessAt: string | null;
    daily: { day: string; local: number; cloud: number; failed: number }[];
  } | null;
  knowledge: { vectors: number; totalVectors: number; documents: number } | null;
  lastHealthCheck: string | null;
};

const LOCAL_COLOR = '#0284c7';
const CLOUD_COLOR = '#d97706';

const PROBLEMS: Record<string, string> = {
  unconfigured: 'Not configured (gateway URL or client secret missing)',
  unreachable: 'Unreachable: the Mac, its gateway or the tunnel is down',
  accessDenied: 'Cloudflare Access refused the service token',
  unauthorized: 'The gateway refused Clarivex’s signature (client secret mismatch)',
  runtimeDown: 'The gateway is up but Ollama is down',
  notAccepting: 'The Mac’s development switch is on',
  badResponse: 'Unexpected answer from the gateway',
};

const CLOUDFLARE: Record<string, { status: Health; text: string }> = {
  connected: { status: 'ok', text: 'Connected through Cloudflare Access' },
  direct: { status: 'warn', text: 'Direct (development: no tunnel)' },
  accessDenied: { status: 'bad', text: 'Access denied (service token)' },
  unreachable: { status: 'bad', text: 'Tunnel unreachable' },
  badResponse: { status: 'warn', text: 'Unexpected response' },
  notConfigured: { status: 'off', text: 'Not configured' },
};

const label = (t: Target) => (t ? `${t.provider === 'local' ? 'Local' : t.provider === 'openai' ? 'OpenAI' : 'Anthropic'} · ${t.model}` : 'None');

function DailyChart({ daily }: { daily: { day: string; local: number; cloud: number; failed: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...daily.map((d) => d.local + d.cloud));
  return (
    <div>
      <div className="flex items-center gap-4 text-xs text-slate-600 mb-2" aria-hidden>
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: LOCAL_COLOR }} />Local</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: CLOUD_COLOR }} />Cloud</span>
      </div>
      <div className="relative h-32 flex items-end gap-1 border-b border-slate-200" role="img" aria-label={`Requests per day for the last ${daily.length} days, local and cloud`}>
        {daily.map((d, i) => {
          const total = d.local + d.cloud;
          return (
            <div key={d.day} className="relative flex-1 h-full flex flex-col justify-end items-stretch" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <div className="flex flex-col justify-end gap-[2px]" style={{ height: `${(total / max) * 100}%` }}>
                {d.cloud > 0 && <div className="rounded-t-[4px]" style={{ background: CLOUD_COLOR, flexGrow: d.cloud, minHeight: 2 }} />}
                {d.local > 0 && <div className={d.cloud > 0 ? '' : 'rounded-t-[4px]'} style={{ background: LOCAL_COLOR, flexGrow: d.local, minHeight: 2 }} />}
              </div>
              {hover === i && (
                <div className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 z-10 whitespace-nowrap rounded-md bg-white border border-slate-200 shadow-lg px-2.5 py-1.5 text-xs text-dark-blue">
                  <div className="font-semibold">{new Date(`${d.day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</div>
                  <div>Local {fmtNum(d.local)} · Cloud {fmtNum(d.cloud)}</div>
                  <div className="text-slate-500">Failed {fmtNum(d.failed)}</div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex justify-between text-[11px] text-slate-500 mt-1">
        <span>{daily[0]?.day ?? ''}</span>
        <span>{daily.at(-1)?.day ?? ''}</span>
      </div>
      <details className="mt-2 text-xs text-slate-600">
        <summary className="cursor-pointer text-slate-500">Table view</summary>
        <table className="mt-2 w-full tabular-nums">
          <thead><tr className="text-left text-slate-500"><th>Day (UTC)</th><th>Local</th><th>Cloud</th><th>Failed</th></tr></thead>
          <tbody>{daily.map((d) => <tr key={d.day}><td>{d.day}</td><td>{d.local}</td><td>{d.cloud}</td><td>{d.failed}</td></tr>)}</tbody>
        </table>
      </details>
    </div>
  );
}

// The Overview tab: where requests go now, the health of everything they depend on, and the last 30 days' figures, all
// from live checks and the activity log
export default function OverviewTab({ data, save }: { data: ConfigResponse | null; save: SaveConfig }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async (force = false) => {
    try {
      setStatus(await api<Status>(`/api/ai-management/overview${force ? '?force=true' : ''}`));
    } catch (error) {
      setMessage({ ok: false, text: (error as Error).message });
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first read, then every 30 s
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  const run = async (action: string, text: string) => {
    setBusy(action);
    setMessage(null);
    try {
      await api('/api/ai-management/test', { method: 'POST', body: JSON.stringify({ action }) });
      await load(true);
      setMessage({ ok: true, text });
    } catch (error) {
      setMessage({ ok: false, text: (error as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const setMode = async (patch: { executionMode?: 'local' | 'cloud'; fallbackEnabled?: boolean }) => {
    if (!data) return;
    setBusy('mode');
    if (await save({ ...data.config, global: { ...data.config.global, ...patch } }, 'overview')) await load();
    setBusy(null);
  };

  const s = status;
  const h = s?.local.health;
  const localStatus: Health = !h ? 'unknown' : h.ok ? (s.local.circuit.status === 'closed' ? 'ok' : 'warn') : h.problem === 'unconfigured' ? 'off' : 'bad';
  const cf = CLOUDFLARE[s?.cloudflare ?? 'notConfigured'] ?? CLOUDFLARE.notConfigured;
  const total = s?.stats ? s.stats.local + s.stats.cloud : 0;
  const localShare = total ? (s!.stats!.local / total) * 100 : 0;
  const mode = data?.config.global.executionMode ?? s?.executionMode;
  const fallbackOn = data?.config.global.fallbackEnabled ?? s?.fallbackEnabled ?? false;

  return (
    <div className="space-y-4">
      <Card
        title="Execution mode"
        description="Where AI requests run by default. Features set to Local Only or Cloud Only on the Feature Routing tab keep their own policy."
        actions={
          <>
            <button className={secondaryButtonClass} onClick={() => run('connection', 'Connection tested.')} disabled={!!busy}>
              <Zap className="w-4 h-4" /> {busy === 'connection' ? 'Testing…' : 'Test connectivity'}
            </button>
            <button className={secondaryButtonClass} onClick={() => run('refreshModels', 'Model availability refreshed.')} disabled={!!busy}>
              <RefreshCw className="w-4 h-4" /> Refresh models
            </button>
            <button className={secondaryButtonClass} onClick={() => run('providers', 'Cloud keys checked.')} disabled={!!busy}>
              <ShieldCheck className="w-4 h-4" /> Check cloud keys
            </button>
            <button className={secondaryButtonClass} onClick={() => { setBusy('health'); void load(true).finally(() => setBusy(null)); }} disabled={!!busy}>
              <Stethoscope className="w-4 h-4" /> Inspect health
            </button>
          </>
        }
      >
        <div className="grid gap-5 lg:grid-cols-[auto_1fr] items-start">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1" role="radiogroup" aria-label="Execution mode">
            {(['local', 'cloud'] as const).map((m) => (
              <button
                key={m}
                role="radio"
                aria-checked={mode === m}
                disabled={!data || busy === 'mode'}
                onClick={() => mode !== m && setMode({ executionMode: m })}
                className={`inline-flex items-center gap-2 px-6 py-3 rounded-lg text-base font-semibold transition-colors ${mode === m ? 'bg-white shadow text-powder-700' : 'text-slate-600 hover:text-dark-blue'}`}
              >
                {m === 'local' ? <Cpu className="w-5 h-5" /> : <Cloud className="w-5 h-5" />}
                {m === 'local' ? 'Local' : 'Cloud'}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label="Active primary model" value={<span className="text-sm">{label(s?.primary ?? null)}</span>} />
            <Stat label="Configured fallback" value={<span className="text-sm">{fallbackOn ? label(s?.fallback ?? null) : 'Off'}</span>} />
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
              <Toggle checked={fallbackOn} disabled={!data || busy === 'mode'} onChange={(v) => setMode({ fallbackEnabled: v })} label="Automatic cloud fallback" description="When the local server can’t answer" />
            </div>
          </div>
        </div>
        {message && <div className="mt-4"><Message message={message} /></div>}
      </Card>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card title="Local AI server" actions={<StatusPill status={localStatus}>{!h ? 'Checking' : h.ok ? 'Available' : 'Unavailable'}</StatusPill>}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-slate-500">Gateway</dt><dd className="truncate font-mono text-xs pt-0.5">{s?.local.setup.gatewayUrl ?? '—'}</dd>
            <dt className="text-slate-500">Server</dt><dd>{h?.serverId ?? '—'}{h?.agentVersion ? <span className="text-slate-500"> · v{h.agentVersion}</span> : null}</dd>
            <dt className="text-slate-500">Latency</dt><dd>{fmtMs(h?.latencyMs)}</dd>
            <dt className="text-slate-500">Models</dt><dd className="text-xs pt-0.5">{h?.installedModels.filter((m) => h.allowedModels.includes(m)).join(', ') || '—'}</dd>
            <dt className="text-slate-500">Circuit</dt><dd>{s ? <Badge tone={s.local.circuit.status === 'closed' ? 'green' : 'amber'}>{s.local.circuit.status}{s.local.circuit.failures ? ` · ${s.local.circuit.failures} failures` : ''}</Badge> : '—'}</dd>
            <dt className="text-slate-500">Last success</dt><dd>{timeAgo(s?.local.lastSuccessAt)}{s?.local.lastSuccessModel ? <span className="text-slate-500"> · {s.local.lastSuccessModel}</span> : null}</dd>
            <dt className="text-slate-500">Health check</dt><dd>{timeAgo(s?.lastHealthCheck)}</dd>
          </dl>
          {h && !h.ok && h.problem && <p className="mt-3 text-xs text-red-700">{PROBLEMS[h.problem] ?? h.problem}</p>}
        </Card>

        <Card title="Cloud providers">
          <ul className="space-y-2">
            {(s?.cloud ?? []).map((c) => (
              <li key={c.provider} className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium">{c.provider === 'openai' ? 'OpenAI' : 'Anthropic'}</span>
                {!c.keySet ? (
                  <StatusPill status="off">No API key</StatusPill>
                ) : c.check ? (
                  <span className="flex items-center gap-2">
                    <span className="text-xs text-slate-500">{fmtMs(c.check.latencyMs)} · {timeAgo(new Date(c.check.checkedAt).toISOString())}</span>
                    <StatusPill status={c.check.ok ? 'ok' : 'bad'}>{c.check.ok ? 'Key accepted' : c.check.message}</StatusPill>
                  </span>
                ) : (
                  <StatusPill status="unknown">Key set · not checked</StatusPill>
                )}
              </li>
            ))}
          </ul>
          <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-sm">
            <span className="font-medium">Cloudflare</span>
            <StatusPill status={cf.status}>{cf.text}</StatusPill>
          </div>
        </Card>

        <Card title="Knowledge and memory">
          <ul className="space-y-2 text-sm">
            <li className="flex items-center justify-between gap-2">
              <span><span className="font-medium">Embeddings</span> <span className="text-xs text-slate-500">{s?.embedding.model}</span></span>
              <StatusPill status={!s ? 'unknown' : s.embedding.available ? 'ok' : 'bad'}>{!s ? 'Checking' : s.embedding.available ? 'Available' : 'Unavailable'}</StatusPill>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span className="font-medium">Memory service</span>
              <StatusPill status={!s ? 'unknown' : s.memory.available ? 'ok' : s.memory.setup.keySet ? 'bad' : 'off'}>{!s ? 'Checking' : s.memory.available ? 'Available' : s.memory.setup.keySet ? 'Unavailable' : 'Not configured'}</StatusPill>
            </li>
            {s && !s.memory.available && <li className="text-xs text-slate-500">{s.memory.message}</li>}
          </ul>
          <div className="grid grid-cols-2 gap-2 mt-4">
            <Stat label="Stored memories" value={fmtNum(s?.memory.total)} hint="Readable by Clarivex" />
            <Stat label="Indexed embeddings" value={fmtNum(s?.knowledge?.vectors)} hint={s?.knowledge ? `${fmtNum(s.knowledge.documents)} documents` : undefined} />
          </div>
        </Card>
      </div>

      <Card title="Requests" description="From the activity log: today (UTC), the last 7 days and the last 30 days. Costs are list-price estimates, not billed amounts.">
        {!s?.stats ? (
          <p className="text-sm text-slate-500">{s ? 'The activity log is unavailable.' : 'Loading…'}</p>
        ) : (
          <div className="space-y-5">
            <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="Today" value={fmtNum(s.stats.today)} />
              <Stat label="7 days" value={fmtNum(s.stats.week)} />
              <Stat label="30 days" value={fmtNum(s.stats.month)} />
              <Stat label="Succeeded" value={fmtNum(s.stats.succeeded)} tone="good" />
              <Stat label="Failed" value={fmtNum(s.stats.failed)} tone={s.stats.failed ? 'bad' : 'default'} />
              <Stat label="Failovers" value={fmtNum(s.stats.failovers)} tone={s.stats.failovers ? 'warn' : 'default'} />
              <Stat label="Avg latency" value={fmtMs(s.stats.avgMs)} hint="Successful requests" />
              <Stat label="Input tokens" value={fmtNum(s.stats.inputTokens)} />
              <Stat label="Output tokens" value={fmtNum(s.stats.outputTokens)} />
              <Stat label="Est. cloud cost" value={fmtUsd(s.stats.estimatedCloudCostUsd)} hint="Estimated, 30 days" />
              <Stat label="Last local success" value={<span className="text-sm">{timeAgo(s.stats.lastLocalSuccessAt)}</span>} hint={fmtDate(s.stats.lastLocalSuccessAt)} />
              <Stat label="Last health check" value={<span className="text-sm">{timeAgo(s.lastHealthCheck)}</span>} hint={fmtDate(s.lastHealthCheck)} />
            </div>
            <div>
              <div className="flex justify-between text-xs text-slate-600 mb-1">
                <span>Local {fmtNum(s.stats.local)} ({localShare.toFixed(0)}%)</span>
                <span>Cloud {fmtNum(s.stats.cloud)} ({total ? (100 - localShare).toFixed(0) : 0}%)</span>
              </div>
              <div className="flex h-3 gap-[2px] rounded-full overflow-hidden bg-slate-100" role="img" aria-label={`Local ${s.stats.local}, cloud ${s.stats.cloud} requests in 30 days`}>
                {s.stats.local > 0 && <div style={{ width: `${localShare}%`, background: LOCAL_COLOR }} />}
                {s.stats.cloud > 0 && <div style={{ width: `${100 - localShare}%`, background: CLOUD_COLOR }} />}
              </div>
              <p className="text-[11px] text-slate-500 mt-1">Local requests have no external API charge; the Mac’s own running costs aren’t counted.</p>
            </div>
            {s.stats.daily.length > 0 && <DailyChart daily={s.stats.daily} />}
          </div>
        )}
      </Card>
    </div>
  );
}
