'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Activity, Bot, Brain, Database, Gauge, ImagePlus, Route, SlidersHorizontal } from 'lucide-react';
import { IMAGE_FEATURE } from '@/lib/ai/features';
import type { AiConfig } from '@/lib/ai/config';
import ActivityLogTab from './ActivityLogTab';
import AiChatTab from './AiChatTab';
import ImageGeneratorTab from './ImageGeneratorTab';
import EmbeddingsTab from './EmbeddingsTab';
import FeatureRoutingTab from './FeatureRoutingTab';
import MemoryManagerTab from './MemoryManagerTab';
import ModelConfigurationTab from './ModelConfigurationTab';
import OverviewTab from './OverviewTab';
import { api, Message } from './primitives';
import type { AiTab } from './tabs';


const TABS: { id: AiTab; label: string; icon: typeof Gauge }[] = [
  { id: 'overview', label: 'Overview', icon: Gauge },
  { id: 'models', label: 'Model Configuration', icon: SlidersHorizontal },
  { id: 'routing', label: 'Feature Routing', icon: Route },
  { id: 'activity', label: 'Activity Log', icon: Activity },
  { id: 'chat', label: 'AI Chat', icon: Bot },
  { id: 'images', label: IMAGE_FEATURE.label, icon: ImagePlus },
  { id: 'embeddings', label: 'Embeddings', icon: Database },
  { id: 'memory', label: 'Memory Manager', icon: Brain },
];

export type ConfigResponse = {
  version: number;
  config: AiConfig;
  updatedAt: string | null;
  updatedBy: string | null;
  catalog: {
    cloudModels: { id: string; provider: 'openai' | 'anthropic'; label: string; contextTokens: number; price: { input: number; cachedInput: number; output: number }; reasoning: boolean; temperature: boolean; available: boolean }[];
    providerKeys: Record<string, { env: string; set: boolean }>;
    knownLocalModels: Record<string, { label: string; contextTokens: number }>;
    discoveredLocalModels: { allowed: string[]; installed: string[]; loaded: string[]; checkedAt: string } | null;
    embeddingModels: Record<string, { provider: 'openai' | 'local'; label: string; dimensions: number; pricePerMillion: number }>;
    features: { id: string; label: string; description: string; kind: 'chat' | 'embedding'; sensitive: boolean; defaultTemperature: number; defaultMaxOutputTokens: number; defaultTimeoutMs: number }[];
    limits: Record<string, { min: number; max: number }>;
    local: { gatewayUrl: string | null; endpointSource: string; clientId: string; clientSecretSet: boolean; accessTokenSet: boolean; direct: boolean };
  };
};

export type SaveConfig = (config: AiConfig, section: string) => Promise<boolean>;

// The AI Management area's tabs. The settings are loaded once here and shared, so a change on one tab (the Overview's
// mode switch, say) shows on the others; each save names the version it started from and a conflict says so. Tabs
// with unsaved drafts are keyed by the version, so a newer save (theirs or someone else's) starts them afresh.
export default function AiManagement({ initialTab, aiLocked, userName }: { initialTab: AiTab; aiLocked: boolean; userName: string }) {
  const [tab, setTab] = useState<AiTab>(initialTab);
  const [data, setData] = useState<ConfigResponse | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saveMessage, setSaveMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = useCallback(async () => {
    try {
      setData(await api<ConfigResponse>('/api/ai-management/config'));
      setLoadError('');
    } catch (error) {
      setLoadError((error as Error).message);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the settings once
    void reload();
  }, [reload]);

  const choose = (next: AiTab) => {
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url);
  };

  const save: SaveConfig = async (config, section) => {
    if (!data) return false;
    try {
      const saved = await api<Omit<ConfigResponse, 'catalog'>>('/api/ai-management/config', { method: 'PUT', body: JSON.stringify({ expectedVersion: data.version, config, section }) });
      setData({ ...data, ...saved });
      setSaveMessage({ ok: true, text: 'Saved. The change applies to the next request.' });
      return true;
    } catch (error) {
      setSaveMessage({ ok: false, text: (error as Error).message });
      if ((error as { status?: number }).status === 409) await reload();
      return false;
    } finally {
      setTimeout(() => setSaveMessage(null), 5_000);
    }
  };

  return (
    <div className="w-full bg-slate-50 min-h-[calc(100vh-4rem)]">
      <section className="px-4 sm:px-6 lg:px-8 pt-8 pb-4 bg-gradient-to-b from-slate-100 to-slate-50 border-b border-slate-200">
        <div className="max-w-7xl mx-auto">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-3xl font-bold bg-gradient-to-r from-powder-600 via-powder-500 to-powder-600 bg-clip-text text-transparent pb-1">AI Management</h1>
              <p className="text-sm text-slate-600">Models, routing, activity, chat, knowledge and memory for Clarivex. Signed in as {userName}.</p>
            </div>
            {data && (
              <p className="text-xs text-slate-500">
                Settings version {data.version}
                {data.updatedAt ? ` · saved ${new Date(data.updatedAt).toLocaleString()}${data.updatedBy ? ` by ${data.updatedBy}` : ''}` : ' · defaults'}
              </p>
            )}
          </div>
          {aiLocked && (
            <p className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">
              <strong>AI lockdown is on.</strong> No AI request will run until it is turned off on the{' '}
              <Link href="/admin" className="font-semibold underline">
                Admin page
              </Link>
              .
            </p>
          )}
          <nav className="mt-5 -mb-4 flex gap-1 overflow-x-auto" role="tablist" aria-label="AI Management">
            {TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => choose(id)}
                className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium whitespace-nowrap rounded-t-lg border border-b-0 transition-colors ${
                  tab === id ? 'bg-white border-slate-200 text-powder-700' : 'bg-transparent border-transparent text-slate-600 hover:text-dark-blue hover:bg-white/60'
                }`}
              >
                <Icon className="w-4 h-4" aria-hidden />
                {label}
              </button>
            ))}
          </nav>
        </div>
      </section>

      <section className="px-4 sm:px-6 lg:px-8 py-6">
        <div className="max-w-7xl mx-auto space-y-4">
          {saveMessage && <Message message={saveMessage} />}
          {loadError && <Message message={{ ok: false, text: `Couldn’t load the AI settings: ${loadError}` }} />}
          {tab === 'overview' && <OverviewTab data={data} save={save} />}
          {tab === 'models' && <ModelConfigurationTab key={data?.version ?? -1} data={data} save={save} reload={reload} />}
          {tab === 'routing' && <FeatureRoutingTab key={data?.version ?? -1} data={data} save={save} reload={reload} />}
          {tab === 'activity' && <ActivityLogTab features={[...(data?.catalog.features ?? []), IMAGE_FEATURE]} />}
          {tab === 'chat' && <AiChatTab data={data} />}
          {tab === 'images' && <ImageGeneratorTab locked={aiLocked} />}
          {tab === 'embeddings' && <EmbeddingsTab key={data?.version ?? -1} data={data} save={save} />}
          {tab === 'memory' && <MemoryManagerTab key={data?.version ?? -1} data={data} save={save} />}
        </div>
      </section>
    </div>
  );
}
