// The AI Management tabs, in order. A plain module (no 'use client'), so the server page can read it too: a value
// exported from a client component reaches a server component only as a client reference.
export const AI_TABS = ['overview', 'models', 'routing', 'activity', 'chat', 'images', 'embeddings', 'memory'] as const;
export type AiTab = (typeof AI_TABS)[number];
