'use client';

import { useMemo, useState } from 'react';
import { Play, Zap } from 'lucide-react';
import type { AiConfig, CloudModelRef, ReasoningEffort } from '@/lib/ai/config';
import type { ConfigResponse, SaveConfig } from './AiManagement';
import { api, Badge, buttonClass, Card, Field, fmtMs, fmtNum, fmtUsd, inputClass, Message, secondaryButtonClass, selectClass, StatusPill, timeAgo, Toggle } from './primitives';

type TestResult = { text: string; provider: string; model: string; durationMs: number; inputTokens: number | null; outputTokens: number | null; costUsd: number | null; requestId: string };
type Health = { ok: boolean; problem: string | null; latencyMs: number | null; serverId: string | null; agentVersion: string | null; allowedModels: string[]; installedModels: string[]; loadedModels: string[]; checkedAt: number };

const num = (v: string) => (v.trim() === '' ? NaN : Number(v));

// The Model Configuration tab: the local gateway, the cloud defaults and fallback, and live tests of either. Credentials
// are only shown as set or not: they live in the server's environment and never reach this page.
export default function ModelConfigurationTab({ data, save, reload }: { data: ConfigResponse | null; save: SaveConfig; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState<AiConfig | null>(data?.config ?? null);
  const [saving, setSaving] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testTarget, setTestTarget] = useState<{ provider: string; model: string }>({ provider: 'local', model: '' });
  const [prompt, setPrompt] = useState('');
  const [result, setResult] = useState<TestResult | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const dirty = useMemo(() => !!data && !!draft && JSON.stringify(data.config) !== JSON.stringify(draft), [data, draft]);

  if (!data || !draft) return <Card><p className="text-sm text-slate-500">Loading…</p></Card>;
  const cat = data.catalog;
  const local = draft.global.local;
  const cloud = draft.global.cloud;
  const discovered = health ? { allowed: health.allowedModels, installed: health.installedModels } : cat.discoveredLocalModels;
  const localOptions = [...new Set([local.defaultModel, ...Object.keys(cat.knownLocalModels), ...(discovered?.allowed ?? [])])].filter((m) => !Object.keys(cat.embeddingModels).includes(m));
  const cloudAvailable = cat.cloudModels.filter((m) => m.available);

  const setLocal = (patch: Partial<AiConfig['global']['local']>) => setDraft({ ...draft, global: { ...draft.global, local: { ...local, ...patch } } });
  const setCloud = (patch: Partial<AiConfig['global']['cloud']>) => setDraft({ ...draft, global: { ...draft.global, cloud: { ...cloud, ...patch } } });
  const refFrom = (id: string): CloudModelRef | null => {
    const m = cat.cloudModels.find((x) => x.id === id);
    return m ? ({ provider: m.provider, model: m.id } as CloudModelRef) : null;
  };

  const runTest = async (action: 'connection' | 'inference') => {
    setTesting(action);
    setMessage(null);
    if (action === 'inference') setResult(null);
    try {
      if (action === 'connection') {
        const r = await api<{ health: Health }>('/api/ai-management/test', { method: 'POST', body: JSON.stringify({ action }) });
        setHealth(r.health);
        await reload();
        setMessage({ ok: r.health.ok, text: r.health.ok ? `Connected to ${r.health.serverId} in ${fmtMs(r.health.latencyMs)}.` : `Not available: ${r.health.problem}` });
      } else {
        const model = testTarget.model || (testTarget.provider === 'local' ? local.defaultModel : cloud.defaultModel.model);
        const r = await api<{ result: TestResult }>('/api/ai-management/test', { method: 'POST', body: JSON.stringify({ action, provider: testTarget.provider, model, prompt }) });
        setResult(r.result);
      }
    } catch (error) {
      setMessage({ ok: false, text: (error as Error).message });
    } finally {
      setTesting(null);
    }
  };

  const onSave = async () => {
    setSaving(true);
    await save(draft, 'models');
    setSaving(false);
  };

  const L = cat.limits;
  const numberInput = (value: number, onChange: (n: number) => void, limits: { min: number; max: number }, step = 1) => (
    <input type="number" className={inputClass} value={Number.isFinite(value) ? value : ''} min={limits.min} max={limits.max} step={step} onChange={(e) => onChange(num(e.target.value))} />
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <Card
          title="Local AI (the Mac)"
          description="RacingCoach’s local AI gateway, reached through Cloudflare Tunnel and Access as the named client “clarivex”."
          actions={
            <button className={secondaryButtonClass} onClick={() => runTest('connection')} disabled={!!testing}>
              <Zap className="w-4 h-4" /> {testing === 'connection' ? 'Testing…' : 'Test connection'}
            </button>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label="Local AI endpoint" hint={`Empty uses LOCAL_AI_GATEWAY_URL${cat.local.endpointSource === 'environment' ? ` (${cat.local.gatewayUrl})` : ''}. https only in production; no path.`}>
                <input className={inputClass} placeholder="https://ai.clarivex.app" value={local.endpoint} onChange={(e) => setLocal({ endpoint: e.target.value })} />
              </Field>
            </div>
            <Field label="Default local model" hint={discovered ? `Installed: ${discovered.installed.filter((m) => discovered.allowed.includes(m)).join(', ') || 'none of the allowed models'}` : 'Test the connection to discover models'}>
              <select className={selectClass} value={local.defaultModel} onChange={(e) => setLocal({ defaultModel: e.target.value })}>
                {localOptions.map((m) => (
                  <option key={m} value={m}>
                    {cat.knownLocalModels[m]?.label ?? m}
                    {discovered && !discovered.installed.includes(m) ? ' (not installed)' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Health check interval (ms)" hint="How long a health answer is trusted">
              {numberInput(local.healthCheckIntervalMs, (n) => setLocal({ healthCheckIntervalMs: n }), L.healthCheckIntervalMs, 1000)}
            </Field>
            <Field label="Connection timeout (ms)">{numberInput(local.connectTimeoutMs, (n) => setLocal({ connectTimeoutMs: n }), L.connectTimeoutMs, 500)}</Field>
            <Field label="Request timeout (ms)">{numberInput(local.requestTimeoutMs, (n) => setLocal({ requestTimeoutMs: n }), L.requestTimeoutMs, 1000)}</Field>
            <Field label="Circuit opens after (failures)">{numberInput(local.circuitFailures, (n) => setLocal({ circuitFailures: n }), L.circuitFailures)}</Field>
            <Field label="Circuit stays open (ms)" hint="Then one trial request">{numberInput(local.circuitOpenMs, (n) => setLocal({ circuitOpenMs: n }), L.circuitOpenMs, 1000)}</Field>
          </div>
          <div className="mt-4 flex flex-wrap gap-2 text-xs">
            <StatusPill status={cat.local.gatewayUrl ? 'ok' : 'off'}>Gateway URL {cat.local.gatewayUrl ? 'set' : 'not set'}</StatusPill>
            <StatusPill status={cat.local.clientSecretSet ? 'ok' : 'bad'}>LOCAL_AI_CLIENT_SECRET {cat.local.clientSecretSet ? 'set' : 'missing'}</StatusPill>
            <StatusPill status={cat.local.accessTokenSet ? 'ok' : cat.local.direct ? 'off' : 'bad'}>Cloudflare service token {cat.local.accessTokenSet ? 'set' : 'missing'}</StatusPill>
            {health && <StatusPill status={health.ok ? 'ok' : 'bad'}>{health.ok ? `Up · ${fmtMs(health.latencyMs)}` : health.problem}</StatusPill>}
            {cat.discoveredLocalModels && <span className="text-slate-500 self-center">Models discovered {timeAgo(cat.discoveredLocalModels.checkedAt)}</span>}
          </div>
        </Card>

        <Card title="Cloud AI" description="The default and fallback models, and the generation settings features inherit.">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Default cloud model">
              <select className={selectClass} value={cloud.defaultModel.model} onChange={(e) => { const r = refFrom(e.target.value); if (r) setCloud({ defaultModel: r }); }}>
                {(['openai', 'anthropic'] as const).map((p) => (
                  <optgroup key={p} label={p === 'openai' ? 'OpenAI' : 'Anthropic'}>
                    {cat.cloudModels.filter((m) => m.provider === p).map((m) => (
                      <option key={m.id} value={m.id} disabled={!m.available && m.id !== cloud.defaultModel.model}>
                        {m.label}{m.available ? '' : ' (no API key)'}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label="Fallback model" hint="Used on an eligible failure when automatic fallback is on">
              <select className={selectClass} value={cloud.fallbackModel?.model ?? ''} onChange={(e) => setCloud({ fallbackModel: e.target.value ? refFrom(e.target.value) : null })}>
                <option value="">None</option>
                {(['openai', 'anthropic'] as const).map((p) => (
                  <optgroup key={p} label={p === 'openai' ? 'OpenAI' : 'Anthropic'}>
                    {cat.cloudModels.filter((m) => m.provider === p).map((m) => (
                      <option key={m.id} value={m.id} disabled={!m.available && m.id !== cloud.fallbackModel?.model}>
                        {m.label}{m.available ? '' : ' (no API key)'}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label="Temperature" hint="Ignored by models that refuse one (GPT-5, Claude 5.5)">{numberInput(cloud.temperature, (n) => setCloud({ temperature: n }), L.temperature, 0.1)}</Field>
            <Field label="Max output tokens">{numberInput(cloud.maxOutputTokens, (n) => setCloud({ maxOutputTokens: n }), L.maxOutputTokens, 256)}</Field>
            <Field label="Context window limit (tokens)" hint="Larger requests are refused, not truncated">{numberInput(cloud.contextWindowTokens, (n) => setCloud({ contextWindowTokens: n }), L.contextWindowTokens, 1024)}</Field>
            <Field label="Reasoning effort" hint="Reasoning models only">
              <select className={selectClass} value={cloud.reasoningEffort} onChange={(e) => setCloud({ reasoningEffort: e.target.value as ReasoningEffort })}>
                {['none', 'low', 'medium', 'high'].map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </Field>
            <Field label="Retries" hint="Timeouts, 429 and 5xx only">{numberInput(cloud.maxRetries, (n) => setCloud({ maxRetries: n }), L.maxRetries)}</Field>
            <div className="self-end pb-1"><Toggle checked={cloud.streaming} onChange={(v) => setCloud({ streaming: v })} label="Streaming responses" description="Cloud answers appear as they’re written" /></div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {Object.entries(cat.providerKeys).map(([p, k]) => (
              <StatusPill key={p} status={k.set ? 'ok' : 'off'}>{k.env} {k.set ? 'set' : 'not set'}</StatusPill>
            ))}
          </div>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button className={buttonClass} onClick={onSave} disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save model configuration'}</button>
        {dirty && <button className={secondaryButtonClass} onClick={() => setDraft(data.config)}>Discard changes</button>}
        {dirty && <span className="text-sm text-amber-700">Unsaved changes</span>}
      </div>

      <Card title="Test inference" description="One short real request on exactly this model, with no fallback. It is logged in the Activity Log like any other.">
        <div className="grid gap-3 md:grid-cols-[180px_240px_1fr_auto] items-end">
          <Field label="Provider">
            <select className={selectClass} value={testTarget.provider} onChange={(e) => setTestTarget({ provider: e.target.value, model: '' })}>
              <option value="local">Local (Mac)</option>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
            </select>
          </Field>
          <Field label="Model">
            <select className={selectClass} value={testTarget.model} onChange={(e) => setTestTarget({ ...testTarget, model: e.target.value })}>
              <option value="">Default</option>
              {testTarget.provider === 'local'
                ? localOptions.map((m) => <option key={m} value={m}>{m}</option>)
                : cloudAvailable.filter((m) => m.provider === testTarget.provider).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </Field>
          <Field label="Prompt (optional)">
            <input className={inputClass} value={prompt} maxLength={2000} placeholder="Reply with one short sentence confirming you are working." onChange={(e) => setPrompt(e.target.value)} />
          </Field>
          <button className={buttonClass} onClick={() => runTest('inference')} disabled={!!testing}>
            <Play className="w-4 h-4" /> {testing === 'inference' ? 'Running…' : 'Run test'}
          </button>
        </div>
        {message && <div className="mt-3"><Message message={message} /></div>}
        {result && (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge tone={result.provider === 'local' ? 'blue' : 'amber'}>{result.provider}</Badge>
              <Badge>{result.model}</Badge>
              <Badge>{fmtMs(result.durationMs)}</Badge>
              <Badge>{fmtNum(result.inputTokens)} in · {fmtNum(result.outputTokens)} out</Badge>
              <Badge>{result.provider === 'local' ? 'No API charge' : `${fmtUsd(result.costUsd, true)} est.`}</Badge>
            </div>
            <p className="text-sm text-dark-blue whitespace-pre-wrap">{result.text}</p>
            <p className="text-[11px] text-slate-500 font-mono">Request {result.requestId}</p>
          </div>
        )}
      </Card>
    </div>
  );
}
