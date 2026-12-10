'use client';

import { useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { AiConfig, FeatureRouting, ModelRef, RoutingPolicy } from '@/lib/ai/config';
import type { AiFeature } from '@/lib/ai/features';
import { effectivePolicy, planRoute } from '@/lib/ai/routing';
import type { ConfigResponse, SaveConfig } from './AiManagement';
import { api, Badge, buttonClass, Card, Message, secondaryButtonClass } from './primitives';

const POLICIES: { value: RoutingPolicy; label: string }[] = [
  { value: 'inherit', label: 'Global mode' },
  { value: 'preferLocal', label: 'Prefer local' },
  { value: 'localOnly', label: 'Local only' },
  { value: 'cloudOnly', label: 'Cloud only' },
];

const cell = 'px-2 py-2 align-top';
const small = 'w-full px-2 py-1.5 rounded-md border border-slate-300 bg-white text-dark-blue text-xs focus:outline-none focus:ring-2 focus:ring-powder-500 disabled:bg-slate-50 disabled:text-slate-400';
const encode = (r: ModelRef | null) => (r ? `${r.provider}|${r.model}` : '');
const decode = (v: string): ModelRef | null => {
  if (!v) return null;
  const [provider, ...rest] = v.split('|');
  return { provider: provider as ModelRef['provider'], model: rest.join('|') };
};

// The Feature Routing tab: each AI feature's policy, models and limits. A row that inherits follows the global settings
// (shown greyed with what it resolves to); the server enforces every one of these on every request.
export default function FeatureRoutingTab({ data, save, reload }: { data: ConfigResponse | null; save: SaveConfig; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState<AiConfig | null>(data?.config ?? null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = useMemo(() => !!data && !!draft && JSON.stringify(data.config.features) !== JSON.stringify(draft.features), [data, draft]);

  if (!data || !draft) return <Card><p className="text-sm text-slate-500">Loading…</p></Card>;
  const cat = data.catalog;
  const localModels = [...new Set([draft.global.local.defaultModel, ...Object.keys(cat.knownLocalModels), ...(cat.discoveredLocalModels?.allowed ?? [])])].filter((m) => !(m in cat.embeddingModels));

  const set = (feature: AiFeature, patch: Partial<FeatureRouting>) => setDraft({ ...draft, features: { ...draft.features, [feature]: { ...draft.features[feature], ...patch } } });

  const modelSelect = (feature: AiFeature, value: ModelRef | null, onChange: (r: ModelRef | null) => void, disabled: boolean, policy: RoutingPolicy) => {
    const allowLocal = policy !== 'cloudOnly';
    const allowCloud = policy !== 'localOnly';
    return (
      <select className={small} value={encode(value)} disabled={disabled} onChange={(e) => onChange(decode(e.target.value))} aria-label={`${feature} model`}>
        <option value="">Default</option>
        {allowLocal && (
          <optgroup label="Local (Mac)">
            {localModels.map((m) => <option key={m} value={`local|${m}`}>{cat.knownLocalModels[m]?.label ?? m}</option>)}
          </optgroup>
        )}
        {allowCloud &&
          (['openai', 'anthropic'] as const).map((p) => (
            <optgroup key={p} label={p === 'openai' ? 'OpenAI' : 'Anthropic'}>
              {cat.cloudModels.filter((m) => m.provider === p).map((m) => (
                <option key={m.id} value={`${p}|${m.id}`} disabled={!m.available}>{m.label}{m.available ? '' : ' (no key)'}</option>
              ))}
            </optgroup>
          ))}
      </select>
    );
  };

  const reset = async (feature: AiFeature) => {
    if (!window.confirm(`Reset “${cat.features.find((f) => f.id === feature)?.label}” to its defaults?`)) return;
    try {
      await api('/api/ai-management/config', { method: 'PUT', body: JSON.stringify({ expectedVersion: data.version, resetFeature: feature }) });
      await reload();
      setMessage({ ok: true, text: 'Reset to the defaults.' });
    } catch (error) {
      setMessage({ ok: false, text: (error as Error).message });
    }
  };

  const onSave = async () => {
    setSaving(true);
    await save(draft, 'routing');
    setSaving(false);
  };

  return (
    <div className="space-y-4">
      <Card
        title="Feature routing"
        description="Each feature’s execution policy and models. “Inherit” follows the global mode and models from the Overview and Model Configuration tabs. Local Only features never send anything to a cloud provider. Embedding models aren’t routed: switching one would make its vectors incomparable, so it’s chosen on the Embeddings tab."
        actions={
          <>
            {dirty && <button className={secondaryButtonClass} onClick={() => setDraft(data.config)}>Discard</button>}
            <button className={buttonClass} onClick={onSave} disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save routing'}</button>
          </>
        }
      >
        {message && <div className="mb-3"><Message message={message} /></div>}
        <div className="overflow-x-auto -mx-5">
          <table className="w-full min-w-[1200px] text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200">
                <th className={`${cell} pl-5`}>Feature</th>
                <th className={cell}>On</th>
                <th className={cell}>Inherit</th>
                <th className={cell}>Policy</th>
                <th className={cell}>Primary</th>
                <th className={cell}>Fallback</th>
                <th className={`${cell} w-20`}>Temp.</th>
                <th className={`${cell} w-24`}>Max tokens</th>
                <th className={`${cell} w-28`}>Timeout ms</th>
                <th className={cell}>Memory</th>
                <th className={cell}>Docs</th>
                <th className={`${cell} pr-5`}>Resolves to</th>
              </tr>
            </thead>
            <tbody>
              {cat.features.map((def) => {
                const feature = def.id as AiFeature;
                const f = draft.features[feature];
                const embedding = def.kind === 'embedding';
                const locked = f.inherit || embedding;
                const plan = planRoute(draft, feature);
                const policy = effectivePolicy(draft, feature);
                return (
                  <tr key={feature} className={`border-b border-slate-100 ${f.enabled ? '' : 'opacity-60'}`}>
                    <td className={`${cell} pl-5`}>
                      <div className="font-medium text-dark-blue flex items-center gap-1.5">
                        {def.label}
                        {def.sensitive && <Badge tone="violet">private</Badge>}
                      </div>
                      <div className="text-[11px] text-slate-500 max-w-[220px]">{def.description}</div>
                    </td>
                    <td className={cell}>
                      <input type="checkbox" className="accent-powder-600 w-4 h-4 mt-1" checked={f.enabled} onChange={(e) => set(feature, { enabled: e.target.checked })} aria-label={`${def.label} enabled`} />
                    </td>
                    <td className={cell}>
                      <input type="checkbox" className="accent-powder-600 w-4 h-4 mt-1" checked={f.inherit} disabled={embedding} onChange={(e) => set(feature, { inherit: e.target.checked })} aria-label={`${def.label} inherits`} />
                    </td>
                    <td className={cell}>
                      {embedding ? (
                        <span className="text-xs text-slate-500">Embeddings tab</span>
                      ) : (
                        <select className={small} value={f.policy} disabled={locked} onChange={(e) => set(feature, { policy: e.target.value as RoutingPolicy })}>
                          {POLICIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                        </select>
                      )}
                    </td>
                    <td className={`${cell} min-w-[160px]`}>{!embedding && modelSelect(feature, f.primary, (r) => set(feature, { primary: r }), locked, f.policy)}</td>
                    <td className={`${cell} min-w-[160px]`}>{!embedding && modelSelect(feature, f.fallback, (r) => set(feature, { fallback: r }), locked || f.policy === 'localOnly', 'cloudOnly')}</td>
                    <td className={cell}>
                      {!embedding && <input className={small} type="number" step={0.1} min={0} max={2} placeholder={String(def.defaultTemperature)} disabled={locked} value={f.temperature ?? ''} onChange={(e) => set(feature, { temperature: e.target.value === '' ? null : Number(e.target.value) })} />}
                    </td>
                    <td className={cell}>
                      {!embedding && <input className={small} type="number" step={256} min={64} placeholder={String(def.defaultMaxOutputTokens)} disabled={locked} value={f.maxOutputTokens ?? ''} onChange={(e) => set(feature, { maxOutputTokens: e.target.value === '' ? null : Number(e.target.value) })} />}
                    </td>
                    <td className={cell}>
                      <input className={small} type="number" step={1000} min={5000} placeholder={String(def.defaultTimeoutMs)} disabled={locked} value={f.timeoutMs ?? ''} onChange={(e) => set(feature, { timeoutMs: e.target.value === '' ? null : Number(e.target.value) })} />
                    </td>
                    <td className={cell}>
                      <input type="checkbox" className="accent-powder-600 w-4 h-4 mt-1" checked={f.memoryRetrieval} disabled={embedding} onChange={(e) => set(feature, { memoryRetrieval: e.target.checked })} aria-label={`${def.label} memory retrieval`} />
                    </td>
                    <td className={cell}>
                      <input type="checkbox" className="accent-powder-600 w-4 h-4 mt-1" checked={f.embeddingRetrieval} disabled={embedding} onChange={(e) => set(feature, { embeddingRetrieval: e.target.checked })} aria-label={`${def.label} document retrieval`} />
                    </td>
                    <td className={`${cell} pr-5`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs space-y-0.5">
                          {embedding ? (
                            <span className="text-slate-600">{draft.embedding.model}</span>
                          ) : plan.ok ? (
                            <>
                              <Badge tone={policy === 'localOnly' ? 'violet' : policy === 'cloudOnly' ? 'amber' : 'blue'}>{POLICIES.find((p) => p.value === policy)?.label}</Badge>
                              {plan.targets.map((t) => (
                                <div key={`${t.role}${t.model}`} className="text-slate-600 whitespace-nowrap">
                                  {t.role === 'fallback' ? '↳ ' : ''}{t.provider === 'local' ? 'Local' : t.provider} · {t.model}
                                </div>
                              ))}
                            </>
                          ) : (
                            <Badge tone="red">{plan.reason === 'featureDisabled' ? 'Disabled' : plan.reason}</Badge>
                          )}
                        </div>
                        <button className="text-slate-400 hover:text-powder-600 p-1" title="Reset to defaults" aria-label={`Reset ${def.label}`} onClick={() => reset(feature)} disabled={dirty}>
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-[11px] text-slate-500 mt-3">Empty number fields use the feature’s default (shown greyed). Reset is available once unsaved changes are saved or discarded.</p>
      </Card>
    </div>
  );
}
