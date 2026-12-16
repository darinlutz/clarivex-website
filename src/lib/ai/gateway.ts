import { randomUUID } from 'node:crypto';
import { isAiLockedDown } from '../aiLockdown';
import { recordActivity, type ActivityRow, type Attempt } from './activity';
import { contextTokensOf, EMBEDDING_MODELS, estimateCost, estimateEmbeddingCost, estimateTokens, isCloudModel, type EmbeddingModel, type Provider } from './catalog';
import { cloudChat, openaiEmbed, ProviderError, providerKeySet, type ChatMessage } from './cloudProviders';
import type { AiConfig, ModelRef } from './config';
import { IMAGE_FEATURE, type AiFeature } from './features';
import { imageModels, imageJob, type ImageRequest } from './localImages';
import { acquireLocal, circuitAllowsNow, GatewayError, localChat, localEmbed, localHealth, localRuntime, releaseLocal } from './localGateway';
import { classifyError, localSkipReason, planRoute, retryDelayMs, type CallSettings, type EffectivePolicy, type SkipReason, type Target } from './routing';
import { currentAiConfig } from './settings';

// The Clarivex AI gateway (docs/ai-management.md): every AI request on the site goes through runAi (chat models) or
// embed (vectors), which read the AI Management settings, decide where the request runs (src/lib/ai/routing.ts), try it
// there, fail over when that's allowed and the failure is eligible, and write one activity row however it ends.
//
// Failover rules:
//   - Local Only never reaches a cloud provider: its plan has no cloud target, and runAi refuses one anyway.
//   - A local attempt is skipped at once (no waiting) when health, the circuit, the model or the context rule it out.
//   - Local answers arrive whole (the Mac's gateway doesn't stream), so a local failure can always fall back.
//   - A cloud answer streams; once its first token has been passed on, nothing is retried or switched: an error after
//     that ends the response as failed, with the partial text, rather than silently splicing another model's answer.
//   - Cloud retries (maxRetries, backoff) are only for timeouts, network errors, 429 and 5xx; never invalid requests
//     or authentication failures.

export class AiGatewayError extends Error {
  constructor(
    public requestId: string,
    public category: string,
    message: string,
    public partialText = ''
  ) {
    super(message);
    this.name = 'AiGatewayError';
  }
}

export type MemoryReport = { status: 'used' | 'none' | 'disabled' | 'failed' | 'skipped'; memories: number; chunks: number };

export async function availableImageModels() {
  return imageModels(await currentAiConfig());
}

export async function generateImage(input: ImageRequest, userId: number, signal: AbortSignal) {
  const id = randomUUID();
  const config = await currentAiConfig();
  if (!(await imageModels(config)).includes(input.model)) throw new AiGatewayError(id, 'modelNotPermitted', 'That image model is not installed.');
  if (await isAiLockedDown().catch(() => true)) throw new AiGatewayError(id, 'lockedDown', 'AI features are locked down.');
  signal.throwIfAborted();
  const started = performance.now();
  try {
    const result = await imageJob(config, id, input);
    if (signal.aborted) return finishImage(await imageJob(config, id, 'DELETE'), userId);
    return finishImage(result, userId);
  } catch (error) {
    await finishImage({ id, model: input.model, durationMs: Math.round(performance.now() - started), progress: 0, status: 'failed' }, userId);
    throw error;
  }
}

export async function checkImageJob(id: string, userId: number, method: 'GET' | 'DELETE') {
  return finishImage(await imageJob(await currentAiConfig(), id, method), userId);
}

async function finishImage(result: Awaited<ReturnType<typeof imageJob>>, userId: number) {
  const { id: requestId, model, status, durationMs } = result;
  if (status !== 'queued' && status !== 'running') {
    const category = status === 'success' ? null : status === 'canceled' ? 'canceled' : 'inference';
    await recordActivity({
      requestId, correlationId: null, feature: IMAGE_FEATURE.id, operation: 'image', userId, requestedProvider: 'local', requestedModel: model,
      actualProvider: 'local', actualModel: model, execution: 'local', policy: 'localOnly', inputTokens: null, outputTokens: null,
      costUsd: 0, durationMs, status, errorCategory: category, failover: false, failoverReason: null, memoryStatus: null,
      memoriesRetrieved: 0, chunksRetrieved: 0, streamed: false, temporary: true,
      attempts: [{ provider: 'local', model, role: 'primary', outcome: status, reason: category, durationMs, retries: 0 }],
    });
  }
  return result;
}

export type RunInput = {
  feature: AiFeature;
  messages: ChatMessage[];
  userId: number | null;
  // A conversation's own model, checked against the feature's policy
  override?: ModelRef | null;
  correlationId?: string | null;
  onToken?: (text: string) => void;
  // Fires once the gateway knows where the answer is coming from (before any token)
  onRoute?: (route: { provider: Provider; model: string; execution: 'local' | 'cloud'; failover: boolean }) => void;
  signal?: AbortSignal;
  memory?: MemoryReport;
  temporary?: boolean;
  settings?: Partial<Pick<CallSettings, 'temperature' | 'maxOutputTokens'>>;
  // The test buttons: one exact target, no fallback
  only?: Target;
  operation?: 'chat' | 'test';
};

export type RunResult = {
  requestId: string;
  text: string;
  provider: Provider;
  model: string;
  execution: 'local' | 'cloud';
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  durationMs: number;
  failover: boolean;
  failoverReason: string | null;
  attempts: Attempt[];
  policy: EffectivePolicy | null;
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

const errorParts = (error: unknown) => {
  if (error instanceof GatewayError || error instanceof ProviderError) return { status: error.status, name: error.name, message: error.message, type: error.type };
  const e = error as { name?: string; message?: string };
  return { status: null, name: e?.name ?? '', message: e?.message ?? String(error), type: null };
};

export async function runAi(input: RunInput): Promise<RunResult> {
  const requestId = randomUUID();
  const started = performance.now();
  const config = await currentAiConfig();
  const attempts: Attempt[] = [];
  let emitted = false;
  let partial = '';
  let policy: EffectivePolicy | null = null;
  let requested: ModelRef | null = null;

  const log = (row: Partial<ActivityRow> & Pick<ActivityRow, 'status'>) =>
    recordActivity({
      requestId,
      correlationId: input.correlationId ?? null,
      feature: input.feature,
      operation: input.operation ?? 'chat',
      userId: input.userId,
      requestedProvider: requested?.provider ?? null,
      requestedModel: requested?.model ?? null,
      actualProvider: null,
      actualModel: null,
      execution: null,
      policy,
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      durationMs: performance.now() - started,
      errorCategory: null,
      failover: false,
      failoverReason: null,
      attempts,
      memoryStatus: input.memory?.status ?? null,
      memoriesRetrieved: input.memory?.memories ?? 0,
      chunksRetrieved: input.memory?.chunks ?? 0,
      streamed: emitted && !!input.onToken,
      temporary: !!input.temporary,
      ...row,
    });

  const refuse = async (category: string, message: string): Promise<never> => {
    await log({ status: 'refused', errorCategory: category });
    throw new AiGatewayError(requestId, category, message);
  };

  if (await isAiLockedDown().catch(() => true)) await refuse('lockedDown', 'AI features are locked down');
  let targets: Target[];
  let settings: CallSettings;
  if (input.only) {
    targets = [{ ...input.only, role: 'primary' }];
    const plan = planRoute(config, input.feature);
    settings = plan.ok ? plan.settings : fallbackSettings(config);
  } else {
    const plan = planRoute(config, input.feature, input.override ?? null);
    if (!plan.ok) {
      const messages = { featureDisabled: 'This AI feature is turned off on the Feature Routing tab', modelNotPermitted: 'That model is not permitted for this feature’s routing policy', noTarget: 'No model is configured for this feature' };
      return refuse(plan.reason, messages[plan.reason]);
    }
    policy = plan.policy;
    targets = plan.targets;
    settings = plan.settings;
  }
  settings = { ...settings, ...input.settings };
  requested = { provider: targets[0].provider, model: targets[0].model };
  const estimated = input.messages.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 0);

  const skip = (target: Target, reason: SkipReason | string) => attempts.push({ provider: target.provider, model: target.model, role: target.role, outcome: 'skipped', reason, durationMs: 0, retries: 0 });
  let lastCategory = 'noTarget';
  let lastMessage = 'No model could answer';

  for (const target of targets) {
    // Defense in depth: whatever the plan says, a Local Only feature never reaches the cloud
    if (policy === 'localOnly' && target.provider !== 'local') {
      skip(target, 'localOnlyPolicy');
      continue;
    }
    if (input.signal?.aborted) break;
    const failover = attempts.length > 0;
    const t0 = performance.now();

    if (target.provider === 'local') {
      const health = await localHealth(config);
      const runtime = localRuntime();
      const reason = localSkipReason({ health, model: target.model, circuitAllowed: circuitAllowsNow(config), estimatedTokens: estimated, inFlight: runtime.inFlight });
      if (reason) {
        skip(target, reason);
        lastCategory = reason;
        lastMessage = `The local AI server can’t take this request (${reason})`;
        continue;
      }
      if (!acquireLocal(config)) {
        skip(target, 'circuitOpen');
        lastCategory = 'circuitOpen';
        continue;
      }
      input.onRoute?.({ provider: 'local', model: target.model, execution: 'local', failover });
      let outcome: 'ok' | 'failed' | 'canceled' = 'failed';
      try {
        const answer = await localChat(config, {
          model: target.model,
          messages: input.messages,
          temperature: settings.temperature,
          maxTokens: settings.maxOutputTokens,
          timeoutMs: settings.localTimeoutMs,
          signal: input.signal,
        });
        outcome = 'ok';
        attempts.push({ provider: 'local', model: target.model, role: target.role, outcome: 'success', reason: null, durationMs: Math.round(performance.now() - t0), retries: 0 });
        if (input.onToken) {
          input.onToken(answer.text);
          emitted = true;
        }
        const result: RunResult = {
          requestId,
          text: answer.text,
          provider: 'local',
          model: answer.model,
          execution: 'local',
          inputTokens: answer.inputTokens,
          outputTokens: answer.outputTokens,
          costUsd: 0,
          durationMs: Math.round(performance.now() - started),
          failover,
          failoverReason: failover ? firstReason(attempts) : null,
          attempts,
          policy,
        };
        await log({ status: 'success', actualProvider: 'local', actualModel: answer.model, execution: 'local', inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, costUsd: 0, failover, failoverReason: result.failoverReason });
        return result;
      } catch (error) {
        const c = classifyError(errorParts(error), 'local');
        const aborted = c.category === 'canceled' && !!input.signal?.aborted;
        // Canceled by the caller, or the Mac busy: neither is the server failing, so neither counts against the circuit
        if (aborted || c.category === 'localBusy') outcome = 'canceled';
        attempts.push({ provider: 'local', model: target.model, role: target.role, outcome: aborted ? 'canceled' : 'failed', reason: c.category, durationMs: Math.round(performance.now() - t0), retries: 0 });
        lastCategory = c.category;
        lastMessage = errorParts(error).message;
        if (aborted || !c.failover) break;
      } finally {
        releaseLocal(config, outcome, target.model);
      }
      continue;
    }

    // Cloud
    if (!isCloudModel(target.model) || !providerKeySet(target.provider)) {
      skip(target, 'providerUnconfigured');
      lastCategory = 'providerUnconfigured';
      lastMessage = `${target.provider} has no API key set`;
      continue;
    }
    if (estimated > Math.min(config.global.cloud.contextWindowTokens, contextTokensOf(target.provider, target.model)) * 0.9) {
      skip(target, 'contextTooLarge');
      lastCategory = 'contextTooLarge';
      lastMessage = 'The request is larger than the configured context window';
      continue;
    }
    let retries = 0;
    let routed = false;
    for (;;) {
      try {
        if (!routed) {
          input.onRoute?.({ provider: target.provider, model: target.model, execution: 'cloud', failover });
          routed = true;
        }
        const stream = !!input.onToken && settings.streaming;
        const answer = await cloudChat({
          model: target.model,
          messages: input.messages,
          temperature: settings.temperature,
          maxOutputTokens: settings.maxOutputTokens,
          reasoningEffort: settings.reasoningEffort,
          timeoutMs: settings.timeoutMs,
          signal: input.signal,
          onToken: stream
            ? (piece) => {
                emitted = true;
                partial += piece;
                input.onToken!(piece);
              }
            : undefined,
        });
        if (!stream && input.onToken) {
          input.onToken(answer.text);
          emitted = true;
        }
        attempts.push({ provider: target.provider, model: target.model, role: target.role, outcome: 'success', reason: null, durationMs: Math.round(performance.now() - t0), retries });
        const costUsd = estimateCost(target.provider, target.model, answer);
        const result: RunResult = {
          requestId,
          text: answer.text,
          provider: target.provider,
          model: answer.model,
          execution: 'cloud',
          inputTokens: answer.inputTokens,
          outputTokens: answer.outputTokens,
          costUsd,
          durationMs: Math.round(performance.now() - started),
          failover,
          failoverReason: failover ? firstReason(attempts) : null,
          attempts,
          policy,
        };
        await log({ status: 'success', actualProvider: target.provider, actualModel: answer.model, execution: 'cloud', inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, costUsd, failover, failoverReason: result.failoverReason });
        return result;
      } catch (error) {
        const parts = errorParts(error);
        const c = classifyError(parts, target.provider);
        const canceled = c.category === 'canceled' && !!input.signal?.aborted;
        // Streaming already began: no retry, no switch
        if (emitted || canceled || !c.retryable || retries >= settings.maxRetries) {
          attempts.push({ provider: target.provider, model: target.model, role: target.role, outcome: canceled ? 'canceled' : 'failed', reason: emitted && !canceled ? `${c.category}AfterStreaming` : c.category, durationMs: Math.round(performance.now() - t0), retries });
          lastCategory = c.category;
          lastMessage = parts.message;
          if (emitted || canceled) {
            await log({ status: canceled ? 'canceled' : 'failed', actualProvider: target.provider, actualModel: target.model, execution: 'cloud', errorCategory: canceled ? 'canceled' : c.category, failover, failoverReason: failover ? firstReason(attempts) : null });
            throw new AiGatewayError(requestId, canceled ? 'canceled' : c.category, canceled ? 'Stopped' : parts.message, partial);
          }
          if (!c.failover) {
            await log({ status: 'failed', actualProvider: target.provider, actualModel: target.model, execution: 'cloud', errorCategory: c.category });
            throw new AiGatewayError(requestId, c.category, parts.message);
          }
          break;
        }
        retries += 1;
        await sleep(retryDelayMs(retries - 1), input.signal).catch(() => undefined);
      }
    }
  }

  const canceled = input.signal?.aborted;
  await log({ status: canceled ? 'canceled' : 'failed', errorCategory: canceled ? 'canceled' : lastCategory, failover: attempts.filter((a) => a.outcome !== 'skipped').length > 1, failoverReason: firstReason(attempts) });
  throw new AiGatewayError(requestId, canceled ? 'canceled' : lastCategory, canceled ? 'Stopped' : lastMessage);
}

function firstReason(attempts: Attempt[]): string | null {
  return attempts.find((a) => a.outcome !== 'success')?.reason ?? null;
}

function fallbackSettings(config: AiConfig): CallSettings {
  return {
    temperature: config.global.cloud.temperature,
    maxOutputTokens: config.global.cloud.maxOutputTokens,
    timeoutMs: 120_000,
    localTimeoutMs: config.global.local.requestTimeoutMs,
    reasoningEffort: config.global.cloud.reasoningEffort,
    streaming: config.global.cloud.streaming,
    maxRetries: config.global.cloud.maxRetries,
    memoryRetrieval: false,
    embeddingRetrieval: false,
  };
}

// ---- Embeddings: the configured model only. A failure fails; another model's vectors would be incomparable. ----

export type EmbedResult = { requestId: string; vectors: number[][]; model: EmbeddingModel; dimensions: number; tokens: number | null; costUsd: number | null };

export async function embed(input: { texts: string[]; userId: number | null; correlationId?: string | null; model?: EmbeddingModel; signal?: AbortSignal }): Promise<EmbedResult> {
  const requestId = randomUUID();
  const started = performance.now();
  const config = await currentAiConfig();
  const model = input.model ?? config.embedding.model;
  const info = EMBEDDING_MODELS[model];
  const provider = info.provider === 'local' ? 'local' : 'openai';
  const base: ActivityRow = {
    requestId,
    correlationId: input.correlationId ?? null,
    feature: 'embeddingGeneration',
    operation: 'embedding',
    userId: input.userId,
    requestedProvider: provider,
    requestedModel: model,
    actualProvider: provider,
    actualModel: model,
    execution: provider === 'local' ? 'local' : 'cloud',
    policy: provider === 'local' ? 'localOnly' : 'cloudOnly',
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    durationMs: 0,
    status: 'success',
    errorCategory: null,
    failover: false,
    failoverReason: null,
    attempts: [],
    memoryStatus: null,
    memoriesRetrieved: 0,
    chunksRetrieved: 0,
    streamed: false,
    temporary: false,
  };
  const fail = async (category: string, message: string): Promise<never> => {
    await recordActivity({ ...base, status: category === 'lockedDown' || category === 'featureDisabled' ? 'refused' : 'failed', errorCategory: category, durationMs: performance.now() - started });
    throw new AiGatewayError(requestId, category, message);
  };
  if (await isAiLockedDown().catch(() => true)) await fail('lockedDown', 'AI features are locked down');
  if (!config.features.embeddingGeneration.enabled) await fail('featureDisabled', 'Embedding generation is turned off on the Feature Routing tab');
  const texts = input.texts.map((t) => t.slice(0, 8_000)).filter((t) => t.trim());
  if (!texts.length) await fail('invalidRequest', 'Nothing to embed');
  try {
    const out = provider === 'local' ? await localEmbed(config, model, texts, input.signal) : await openaiEmbed(model, texts, input.signal);
    const tokens = out.tokens ?? texts.reduce((s, t) => s + estimateTokens(t), 0);
    const dimensions = out.vectors[0]?.length ?? 0;
    if (dimensions !== info.dimensions) await fail('invalidOutput', `${model} returned ${dimensions} dimensions, not ${info.dimensions}`);
    const costUsd = estimateEmbeddingCost(model, tokens);
    await recordActivity({ ...base, inputTokens: tokens, costUsd, durationMs: performance.now() - started, attempts: [{ provider, model, role: 'primary', outcome: 'success', reason: null, durationMs: Math.round(performance.now() - started), retries: 0 }] });
    return { requestId, vectors: out.vectors, model, dimensions, tokens, costUsd };
  } catch (error) {
    if (error instanceof AiGatewayError) throw error;
    const parts = errorParts(error);
    const c = classifyError(parts, provider);
    return fail(c.category, parts.message);
  }
}
