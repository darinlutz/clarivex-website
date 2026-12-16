// Every Clarivex AI feature the AI gateway (src/lib/ai/gateway.ts) routes, with its defaults. A new AI feature is a new
// entry here, and is then configurable on the Feature Routing tab and logged under its key with no other change.
// No imports, so client components and `node --test` can use it.

export type FeatureKind = 'chat' | 'embedding';

export const IMAGE_FEATURE = { id: 'imageGeneration', label: 'Image Generator', defaultModel: 'Z-Image-Turbo' };

export type FeatureDefinition = {
  label: string;
  description: string;
  kind: FeatureKind;
  // Private by nature: the default policy keeps it on the Mac
  sensitive: boolean;
  // Defaults when the feature isn't inheriting the global settings
  defaultTemperature: number;
  defaultMaxOutputTokens: number;
  defaultTimeoutMs: number;
  memoryRetrieval: boolean;
  embeddingRetrieval: boolean;
};

export const AI_FEATURES = {
  chat: {
    label: 'General AI Chat',
    description: 'The AI Chat tab',
    kind: 'chat',
    sensitive: false,
    defaultTemperature: 0.7,
    defaultMaxOutputTokens: 4096,
    defaultTimeoutMs: 120_000,
    memoryRetrieval: true,
    embeddingRetrieval: true,
  },
  memoryExtraction: {
    label: 'Memory extraction',
    description: 'Deciding what in a chat is worth remembering (explicit "remember this" commands)',
    kind: 'chat',
    sensitive: true,
    defaultTemperature: 0,
    defaultMaxOutputTokens: 1024,
    defaultTimeoutMs: 60_000,
    memoryRetrieval: false,
    embeddingRetrieval: false,
  },
  memoryConsolidation: {
    label: 'Memory consolidation',
    description: 'Merging duplicate or overlapping memories in the Memory Manager',
    kind: 'chat',
    sensitive: true,
    defaultTemperature: 0,
    defaultMaxOutputTokens: 1024,
    defaultTimeoutMs: 60_000,
    memoryRetrieval: false,
    embeddingRetrieval: false,
  },
  memoryRetrieval: {
    label: 'Memory retrieval and reranking',
    description: 'Answering "what do you remember about…" from retrieved memories',
    kind: 'chat',
    sensitive: true,
    defaultTemperature: 0.2,
    defaultMaxOutputTokens: 1024,
    defaultTimeoutMs: 60_000,
    memoryRetrieval: true,
    embeddingRetrieval: false,
  },
  embeddingGeneration: {
    label: 'Embedding generation',
    description: 'Vectors for the knowledge base (model chosen on the Embeddings tab, never switched automatically)',
    kind: 'embedding',
    sensitive: false,
    defaultTemperature: 0,
    defaultMaxOutputTokens: 0,
    defaultTimeoutMs: 60_000,
    memoryRetrieval: false,
    embeddingRetrieval: false,
  },
  documentSummarization: {
    label: 'Document summarization',
    description: 'Summaries of knowledge base documents',
    kind: 'chat',
    sensitive: false,
    defaultTemperature: 0.2,
    defaultMaxOutputTokens: 2048,
    defaultTimeoutMs: 120_000,
    memoryRetrieval: false,
    embeddingRetrieval: false,
  },
  documentAnalysis: {
    label: 'Document analysis',
    description: 'Questions answered from knowledge base documents',
    kind: 'chat',
    sensitive: false,
    defaultTemperature: 0.2,
    defaultMaxOutputTokens: 4096,
    defaultTimeoutMs: 120_000,
    memoryRetrieval: false,
    embeddingRetrieval: true,
  },
  structuredExtraction: {
    label: 'Structured data extraction',
    description: 'Turning text into JSON fields',
    kind: 'chat',
    sensitive: false,
    defaultTemperature: 0,
    defaultMaxOutputTokens: 2048,
    defaultTimeoutMs: 90_000,
    memoryRetrieval: false,
    embeddingRetrieval: false,
  },
  research: {
    label: 'Research and reasoning',
    description: 'Longer multi-step reasoning',
    kind: 'chat',
    sensitive: false,
    defaultTemperature: 0.3,
    defaultMaxOutputTokens: 8192,
    defaultTimeoutMs: 180_000,
    memoryRetrieval: true,
    embeddingRetrieval: true,
  },
  general: {
    label: 'General application AI requests',
    description: 'Any other Clarivex AI call, and the Model Configuration tab’s test inference',
    kind: 'chat',
    sensitive: false,
    defaultTemperature: 0.5,
    defaultMaxOutputTokens: 2048,
    defaultTimeoutMs: 90_000,
    memoryRetrieval: false,
    embeddingRetrieval: false,
  },
} as const satisfies Record<string, FeatureDefinition>;

export type AiFeature = keyof typeof AI_FEATURES;
export const AI_FEATURE_IDS = Object.keys(AI_FEATURES) as AiFeature[];
export const isAiFeature = (v: unknown): v is AiFeature => typeof v === 'string' && Object.hasOwn(AI_FEATURES, v);
export const CHAT_FEATURES = AI_FEATURE_IDS.filter((f) => AI_FEATURES[f].kind === 'chat');
