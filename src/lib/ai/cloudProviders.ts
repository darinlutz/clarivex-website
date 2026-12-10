import { CLOUD_MODELS, PROVIDER_KEYS, type CloudModel, type CloudProvider } from './catalog';
import type { ReasoningEffort } from './config';

// The cloud providers, called over HTTPS from this server only, with streaming and token usage (docs/ai-management.md).
// The same OpenAI and Anthropic models as TalkNinja's AI Model Control; plain fetch rather than LangChain so chat can
// stream token by token and the gateway sees each error's HTTP status for its retry and failover rules. API keys come
// from the environment and never leave this file.

export class ProviderError extends Error {
  constructor(
    public status: number | null,
    public type: string | null,
    message: string
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export type CloudCall = {
  model: CloudModel;
  messages: ChatMessage[];
  temperature: number;
  maxOutputTokens: number;
  reasoningEffort: ReasoningEffort;
  timeoutMs: number;
  signal?: AbortSignal;
  // Given: the answer streams, each piece passed here as it arrives
  onToken?: (text: string) => void;
};

export type CloudAnswer = { text: string; model: string; inputTokens: number | null; cachedInputTokens: number | null; outputTokens: number | null };

export const providerKeySet = (provider: CloudProvider) => !!process.env[PROVIDER_KEYS[provider]];

function keyFor(provider: CloudProvider): string {
  const key = process.env[PROVIDER_KEYS[provider]];
  if (!key) throw new ProviderError(null, 'unconfigured', `${PROVIDER_KEYS[provider]} is not set`);
  return key;
}

const signalFor = (call: { timeoutMs: number; signal?: AbortSignal }) =>
  call.signal ? AbortSignal.any([call.signal, AbortSignal.timeout(call.timeoutMs)]) : AbortSignal.timeout(call.timeoutMs);

async function failure(response: Response, provider: string): Promise<ProviderError> {
  const text = await response.text().catch(() => '');
  let type: string | null = null;
  let message = `${provider} answered HTTP ${response.status}`;
  try {
    const body = JSON.parse(text) as { error?: { type?: string; code?: string; message?: string } };
    type = body.error?.type ?? body.error?.code ?? null;
    // The provider's own message, cut short; it never contains our key
    if (body.error?.message) message = `${message}: ${body.error.message.slice(0, 300)}`;
  } catch {
    // not JSON
  }
  return new ProviderError(response.status, type, message);
}

// Server-sent events: yields each event's data
async function* sse(response: Response): AsyncGenerator<{ event: string | null; data: string }> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary: number;
    while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, '');
      let event: string | null = null;
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (data.length) yield { event, data: data.join('\n') };
    }
  }
}

// ---- OpenAI (Chat Completions) ----

async function openaiChat(call: CloudCall): Promise<CloudAnswer> {
  const info = CLOUD_MODELS[call.model];
  const stream = !!call.onToken;
  const body: Record<string, unknown> = {
    model: call.model,
    messages: call.messages,
    max_completion_tokens: call.maxOutputTokens,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
  };
  if (info.temperature) body.temperature = call.temperature;
  if (info.reasoning && call.reasoningEffort !== 'none') body.reasoning_effort = call.reasoningEffort;
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${keyFor('openai')}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: signalFor(call),
  });
  if (!response.ok) throw await failure(response, 'OpenAI');
  type Usage = { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
  const usageOf = (u: Usage | undefined) => ({ inputTokens: u?.prompt_tokens ?? null, cachedInputTokens: u?.prompt_tokens_details?.cached_tokens ?? null, outputTokens: u?.completion_tokens ?? null });
  if (!stream) {
    const json = (await response.json()) as { model?: string; choices?: { message?: { content?: string } }[]; usage?: Usage };
    return { text: json.choices?.[0]?.message?.content ?? '', model: json.model ?? call.model, ...usageOf(json.usage) };
  }
  let text = '';
  let model = call.model as string;
  let usage: Usage | undefined;
  for await (const { data } of sse(response)) {
    if (data === '[DONE]') break;
    const chunk = JSON.parse(data) as { model?: string; choices?: { delta?: { content?: string } }[]; usage?: Usage; error?: { message?: string } };
    if (chunk.error) throw new ProviderError(500, 'streamError', `OpenAI: ${chunk.error.message ?? 'stream error'}`);
    if (chunk.model) model = chunk.model;
    const piece = chunk.choices?.[0]?.delta?.content;
    if (piece) {
      text += piece;
      call.onToken!(piece);
    }
    if (chunk.usage) usage = chunk.usage;
  }
  return { text, model, ...usageOf(usage) };
}

// ---- Anthropic (Messages) ----

function anthropicMessages(messages: ChatMessage[]) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  // Anthropic wants user and assistant turns alternating, starting with the user: merge neighbours of one role
  const turns: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const last = turns.at(-1);
    if (last && last.role === m.role) last.content += `\n\n${m.content}`;
    else turns.push({ role: m.role, content: m.content });
  }
  if (turns[0]?.role !== 'user') turns.unshift({ role: 'user', content: '(conversation continues)' });
  return { system, turns };
}

async function anthropicChat(call: CloudCall): Promise<CloudAnswer> {
  const info = CLOUD_MODELS[call.model];
  const stream = !!call.onToken;
  const { system, turns } = anthropicMessages(call.messages);
  const body: Record<string, unknown> = { model: call.model, max_tokens: call.maxOutputTokens, messages: turns, stream };
  if (system) body.system = system;
  // Current Claude models refuse a temperature; they take an effort instead
  if (info.temperature) body.temperature = Math.min(1, call.temperature);
  if (info.reasoning && call.reasoningEffort !== 'none') body.output_config = { effort: call.reasoningEffort };
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': keyFor('anthropic'), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: signalFor(call),
  });
  if (!response.ok) throw await failure(response, 'Anthropic');
  type Usage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  if (!stream) {
    const json = (await response.json()) as { model?: string; content?: { type: string; text?: string }[]; usage?: Usage };
    const text = (json.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
    const u = json.usage;
    const cached = u?.cache_read_input_tokens ?? 0;
    return { text, model: json.model ?? call.model, inputTokens: u ? (u.input_tokens ?? 0) + cached + (u.cache_creation_input_tokens ?? 0) : null, cachedInputTokens: u ? cached : null, outputTokens: u?.output_tokens ?? null };
  }
  let text = '';
  let model = call.model as string;
  let input: number | null = null;
  let cached: number | null = null;
  let output: number | null = null;
  for await (const { data } of sse(response)) {
    const event = JSON.parse(data) as {
      type: string;
      message?: { model?: string; usage?: Usage };
      delta?: { type?: string; text?: string };
      usage?: Usage;
      error?: { type?: string; message?: string };
    };
    if (event.type === 'error') throw new ProviderError(event.error?.type === 'overloaded_error' ? 529 : 500, event.error?.type ?? 'streamError', `Anthropic: ${event.error?.message ?? 'stream error'}`);
    if (event.type === 'message_start') {
      model = event.message?.model ?? model;
      const u = event.message?.usage;
      cached = u?.cache_read_input_tokens ?? 0;
      input = (u?.input_tokens ?? 0) + cached + (u?.cache_creation_input_tokens ?? 0);
      output = u?.output_tokens ?? null;
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && event.delta.text) {
      text += event.delta.text;
      call.onToken!(event.delta.text);
    } else if (event.type === 'message_delta' && event.usage?.output_tokens !== undefined) {
      output = event.usage.output_tokens;
    }
  }
  return { text, model, inputTokens: input, cachedInputTokens: cached, outputTokens: output };
}

export function cloudChat(call: CloudCall): Promise<CloudAnswer> {
  return CLOUD_MODELS[call.model].provider === 'anthropic' ? anthropicChat(call) : openaiChat(call);
}

export async function openaiEmbed(model: string, inputs: string[], signal?: AbortSignal): Promise<{ vectors: number[][]; tokens: number | null }> {
  const vectors: number[][] = [];
  let tokens: number | null = null;
  for (let i = 0; i < inputs.length; i += 96) {
    const response = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: { authorization: `Bearer ${keyFor('openai')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: inputs.slice(i, i + 96) }),
      signal: signal ?? AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw await failure(response, 'OpenAI');
    const json = (await response.json()) as { data: { embedding: number[]; index: number }[]; usage?: { prompt_tokens?: number } };
    vectors.push(...json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding));
    if (typeof json.usage?.prompt_tokens === 'number') tokens = (tokens ?? 0) + json.usage.prompt_tokens;
  }
  return { vectors, tokens };
}

// A cheap authenticated call that confirms a key works, for the Overview's provider availability
export async function testProviderKey(provider: CloudProvider): Promise<{ ok: boolean; status: number | null; latencyMs: number; message: string }> {
  const started = performance.now();
  try {
    const response =
      provider === 'openai'
        ? await fetch('https://api.openai.com/v1/models?limit=1', { headers: { authorization: `Bearer ${keyFor('openai')}` }, signal: AbortSignal.timeout(8_000) })
        : await fetch('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': keyFor('anthropic'), 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(8_000) });
    await response.body?.cancel();
    return { ok: response.ok, status: response.status, latencyMs: Math.round(performance.now() - started), message: response.ok ? 'Key accepted' : `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, status: null, latencyMs: Math.round(performance.now() - started), message: error instanceof ProviderError ? error.message : 'Unreachable' };
  }
}
