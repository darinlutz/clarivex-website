import { createHash } from 'node:crypto';
import { query, transaction } from '../db';
import { EMBEDDING_MODELS, EMBEDDING_VERSION, estimateTokens } from '../ai/catalog';
import { chunkText, cosine, type ContextChunk } from '../ai/contextRules';
import { embed } from '../ai/gateway';
import { ensureAiSchema } from '../ai/schema';
import { audit, currentAiConfig } from '../ai/settings';

// The Clarivex knowledge base (docs/ai-management.md, Embeddings): documents in four namespaces, chunked and embedded
// with the one model chosen on the Embeddings tab. Same design as RacingCoach's Race Engineering knowledge base:
// vectors as REAL[] in Postgres, cosine in memory (no pgvector needed at this size), every chunk labelled with the
// model, dimensions and version that made it. Search compares only chunks of the active model and version; after a
// model change the others wait for a controlled reindex and are never mixed in.

export const KNOWLEDGE_NAMESPACES = ['personal', 'clarivex', 'talkninja', 'racingcoach'] as const;
export type KnowledgeNamespace = (typeof KNOWLEDGE_NAMESPACES)[number];
export const isKnowledgeNamespace = (v: unknown): v is KnowledgeNamespace => typeof v === 'string' && (KNOWLEDGE_NAMESPACES as readonly string[]).includes(v);

const MAX_DOCUMENT_CHARS = 2_000_000;
const MAX_SEARCH_CHUNKS = 25_000;

export class KnowledgeError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export type DocumentView = {
  id: string;
  namespace: KnowledgeNamespace;
  title: string;
  source: 'upload' | 'text';
  fileName: string | null;
  mimeType: string | null;
  sizeBytes: number;
  metadata: Record<string, unknown>;
  status: 'pending' | 'indexing' | 'indexed' | 'failed';
  error: string | null;
  attempts: number;
  embeddingModel: string | null;
  dimensions: number | null;
  embeddingVersion: string | null;
  chunkCount: number;
  createdAt: string;
  indexedAt: string | null;
  createdBy: string | null;
  stale: boolean;
};

const toDocument = (r: Record<string, unknown>, activeModel: string): DocumentView => ({
  id: r.id as string,
  namespace: r.namespace as KnowledgeNamespace,
  title: r.title as string,
  source: r.source as 'upload' | 'text',
  fileName: r.file_name as string | null,
  mimeType: r.mime_type as string | null,
  sizeBytes: r.size_bytes as number,
  metadata: (r.metadata as Record<string, unknown>) ?? {},
  status: r.status as DocumentView['status'],
  error: r.error as string | null,
  attempts: r.attempts as number,
  embeddingModel: r.embedding_model as string | null,
  dimensions: r.dimensions as number | null,
  embeddingVersion: r.embedding_version as string | null,
  chunkCount: r.chunk_count as number,
  createdAt: (r.created_at as Date).toISOString(),
  indexedAt: r.indexed_at ? (r.indexed_at as Date).toISOString() : null,
  createdBy: (r.user_name as string | null) ?? null,
  stale: r.status === 'indexed' && (r.embedding_model !== activeModel || r.embedding_version !== EMBEDDING_VERSION),
});

export async function addDocument(input: {
  namespace: KnowledgeNamespace;
  title: string;
  source: 'upload' | 'text';
  fileName?: string | null;
  mimeType?: string | null;
  sizeBytes?: number;
  content: string;
  metadata?: Record<string, unknown>;
  userId: number;
}): Promise<{ document: DocumentView; duplicate: boolean }> {
  await ensureAiSchema();
  const content = input.content.replace(/\u0000/g, '').trim();
  if (!content) throw new KnowledgeError(400, 'The document has no text');
  if (content.length > MAX_DOCUMENT_CHARS) throw new KnowledgeError(413, 'The document is over 2 million characters');
  const hash = createHash('sha256').update(content).digest('hex');
  const config = await currentAiConfig();
  const inserted = await query(
    `INSERT INTO clarivex."KnowledgeDocuments" (namespace, title, source, file_name, mime_type, size_bytes, metadata, content, content_hash, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (namespace, content_hash) DO NOTHING RETURNING *`,
    [input.namespace, input.title.slice(0, 200), input.source, input.fileName?.slice(0, 200) ?? null, input.mimeType?.slice(0, 100) ?? null, input.sizeBytes ?? Buffer.byteLength(content), JSON.stringify(input.metadata ?? {}), content, hash, input.userId]
  );
  if (!inserted[0]) {
    const [existing] = await query(`SELECT * FROM clarivex."KnowledgeDocuments" WHERE namespace = $1 AND content_hash = $2`, [input.namespace, hash]);
    return { document: toDocument(existing, config.embedding.model), duplicate: true };
  }
  await audit(input.userId, 'knowledge.add', inserted[0].id as string, { namespace: input.namespace, title: input.title.slice(0, 100), chars: content.length });
  const document = await indexDocument(inserted[0].id as string, input.userId);
  return { document, duplicate: false };
}

// (Re)builds a document's chunks with the active embedding model. Old chunks are replaced in one transaction, so a
// search never sees half a document; a failure leaves the document "failed" with its old chunks gone only once the
// new ones are written.
export async function indexDocument(id: string, userId: number | null): Promise<DocumentView> {
  await ensureAiSchema();
  const config = await currentAiConfig();
  const model = config.embedding.model;
  const [doc] = await query(
    `UPDATE clarivex."KnowledgeDocuments" SET status = 'indexing', attempts = attempts + 1, error = NULL WHERE id = $1 AND status <> 'indexing' RETURNING *`,
    [id]
  );
  if (!doc) {
    const [current] = await query(`SELECT * FROM clarivex."KnowledgeDocuments" WHERE id = $1`, [id]);
    if (!current) throw new KnowledgeError(404, 'No such document');
    throw new KnowledgeError(409, 'This document is being indexed already');
  }
  try {
    const chunks = chunkText(doc.content as string, config.embedding.chunkChars, config.embedding.chunkOverlap);
    if (!chunks.length) throw new Error('The document has no text to index');
    const out = await embed({ texts: chunks, userId, correlationId: `knowledge:${id}`, model });
    const dims = out.dimensions;
    await transaction(async (client) => {
      await client.query(`DELETE FROM clarivex."KnowledgeChunks" WHERE document_id = $1`, [id]);
      for (let i = 0; i < chunks.length; i += 50) {
        const params: unknown[] = [];
        const rows: string[] = [];
        for (let j = i; j < Math.min(chunks.length, i + 50); j++) {
          const b = params.length;
          params.push(id, j, chunks[j], out.vectors[j], model, dims, EMBEDDING_VERSION, estimateTokens(chunks[j]));
          rows.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}::real[], $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8})`);
        }
        await client.query(
          `INSERT INTO clarivex."KnowledgeChunks" (document_id, ordinal, content, embedding, embedding_model, dimensions, embedding_version, tokens) VALUES ${rows.join(', ')}`,
          params
        );
      }
      await client.query(
        `UPDATE clarivex."KnowledgeDocuments" SET status = 'indexed', embedding_model = $2, dimensions = $3, embedding_version = $4, chunk_count = $5, indexed_at = now(), error = NULL WHERE id = $1`,
        [id, model, dims, EMBEDDING_VERSION, chunks.length]
      );
    });
  } catch (error) {
    const message = (error as Error).message.slice(0, 500);
    await query(`UPDATE clarivex."KnowledgeDocuments" SET status = 'failed', error = $2 WHERE id = $1`, [id, message]);
    console.error(`Knowledge document ${id} failed to index: ${message}`);
  }
  return getDocument(id);
}

export async function getDocument(id: string): Promise<DocumentView> {
  await ensureAiSchema();
  const config = await currentAiConfig();
  const [row] = await query(`SELECT d.*, u.user_name FROM clarivex."KnowledgeDocuments" d LEFT JOIN clarivex."Users" u ON u.id = d.created_by WHERE d.id = $1`, [id]);
  if (!row) throw new KnowledgeError(404, 'No such document');
  return toDocument(row, config.embedding.model);
}

export async function documentChunks(id: string, limit = 200) {
  await ensureAiSchema();
  const rows = await query<{ ordinal: number; content: string; embedding_model: string; dimensions: number; embedding_version: string; tokens: number }>(
    `SELECT ordinal, content, embedding_model, dimensions, embedding_version, tokens FROM clarivex."KnowledgeChunks" WHERE document_id = $1 ORDER BY ordinal LIMIT $2`,
    [id, Math.min(500, limit)]
  );
  return rows.map((r) => ({ ordinal: r.ordinal, content: r.content, model: r.embedding_model, dimensions: r.dimensions, version: r.embedding_version, tokens: r.tokens }));
}

export async function listDocuments(f: { namespace?: string; status?: string; q?: string; source?: string; limit?: number; offset?: number }) {
  await ensureAiSchema();
  const config = await currentAiConfig();
  const params: unknown[] = [];
  const where: string[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.namespace && isKnowledgeNamespace(f.namespace)) where.push(`d.namespace = ${p(f.namespace)}`);
  if (f.status && ['pending', 'indexing', 'indexed', 'failed'].includes(f.status)) where.push(`d.status = ${p(f.status)}`);
  if (f.source === 'upload' || f.source === 'text') where.push(`d.source = ${p(f.source)}`);
  if (f.q?.trim()) where.push(`(d.title ILIKE ${p(`%${f.q.trim().slice(0, 100).replace(/[%_\\]/g, (c) => `\\${c}`)}%`)} OR d.file_name ILIKE $${params.length})`);
  const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(200, Math.max(1, f.limit ?? 50));
  const offset = Math.max(0, f.offset ?? 0);
  const [rows, [count]] = await Promise.all([
    query(`SELECT d.*, u.user_name FROM clarivex."KnowledgeDocuments" d LEFT JOIN clarivex."Users" u ON u.id = d.created_by ${sql} ORDER BY d.created_at DESC LIMIT ${limit} OFFSET ${offset}`, params),
    query<{ n: string }>(`SELECT count(*) AS n FROM clarivex."KnowledgeDocuments" d ${sql}`, params),
  ]);
  return { items: rows.map((r) => toDocument(r, config.embedding.model)), total: Number(count.n) };
}

export async function deleteDocument(id: string, userId: number) {
  await ensureAiSchema();
  // Its chunks and vectors go with it (ON DELETE CASCADE)
  const [row] = await query<{ title: string; namespace: string; chunk_count: number }>(`DELETE FROM clarivex."KnowledgeDocuments" WHERE id = $1 RETURNING title, namespace, chunk_count`, [id]);
  if (!row) throw new KnowledgeError(404, 'No such document');
  await audit(userId, 'knowledge.delete', id, { title: row.title.slice(0, 100), namespace: row.namespace, chunks: row.chunk_count });
}

export type SearchHit = ContextChunk & { model: string };

// Semantic search over the active model's chunks. A failed query embedding falls back to keyword matching, said so.
export async function searchKnowledge(input: { query: string; namespaces: KnowledgeNamespace[]; limit?: number; minSimilarity?: number; userId: number | null; correlationId?: string | null }): Promise<{ hits: SearchHit[]; mode: 'semantic' | 'keyword'; degraded: string | null; model: string; searched: number }> {
  await ensureAiSchema();
  const config = await currentAiConfig();
  const model = config.embedding.model;
  const limit = Math.min(50, Math.max(1, input.limit ?? config.embedding.maxResults));
  const minSimilarity = input.minSimilarity ?? config.embedding.minSimilarity;
  const namespaces = input.namespaces.filter(isKnowledgeNamespace);
  if (!namespaces.length || !input.query.trim()) return { hits: [], mode: 'semantic', degraded: null, model, searched: 0 };
  let vector: number[] | null = null;
  let degraded: string | null = null;
  try {
    vector = (await embed({ texts: [input.query.slice(0, 8_000)], userId: input.userId, correlationId: input.correlationId, model })).vectors[0];
  } catch (error) {
    degraded = `Semantic search unavailable (${(error as Error).message.slice(0, 120)}); keyword results shown`;
  }
  if (!vector) {
    const terms = input.query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)?.slice(0, 8) ?? [];
    if (!terms.length) return { hits: [], mode: 'keyword', degraded, model, searched: 0 };
    const rows = await query<{ document_id: string; title: string; namespace: string; ordinal: number; content: string }>(
      `SELECT DISTINCT ON (c.document_id, c.ordinal) c.document_id, d.title, d.namespace, c.ordinal, c.content FROM clarivex."KnowledgeChunks" c
       JOIN clarivex."KnowledgeDocuments" d ON d.id = c.document_id
       WHERE d.namespace = ANY($1::text[]) AND c.content ILIKE ANY($2::text[]) LIMIT 500`,
      [namespaces, terms.map((t) => `%${t.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`)]
    );
    const scored = rows.map((r) => ({ documentId: r.document_id, title: r.title, namespace: r.namespace, ordinal: r.ordinal, content: r.content, model: 'keyword', similarity: terms.filter((t) => r.content.toLowerCase().includes(t)).length / terms.length }));
    return { hits: scored.sort((a, b) => b.similarity - a.similarity).slice(0, limit), mode: 'keyword', degraded, model, searched: rows.length };
  }
  const rows = await query<{ document_id: string; title: string; namespace: string; ordinal: number; content: string; embedding: number[] }>(
    `SELECT c.document_id, d.title, d.namespace, c.ordinal, c.content, c.embedding FROM clarivex."KnowledgeChunks" c
     JOIN clarivex."KnowledgeDocuments" d ON d.id = c.document_id
     WHERE d.namespace = ANY($1::text[]) AND c.embedding_model = $2 AND c.embedding_version = $3 AND c.dimensions = $4 AND d.status = 'indexed'
     LIMIT ${MAX_SEARCH_CHUNKS}`,
    [namespaces, model, EMBEDDING_VERSION, EMBEDDING_MODELS[model].dimensions]
  );
  const hits = rows
    .map((r) => ({ documentId: r.document_id, title: r.title, namespace: r.namespace, ordinal: r.ordinal, content: r.content, model, similarity: cosine(vector!, r.embedding) }))
    .filter((h) => h.similarity >= minSimilarity)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
  return { hits, mode: 'semantic', degraded: rows.length >= MAX_SEARCH_CHUNKS ? 'Searched the first 25,000 chunks only' : null, model, searched: rows.length };
}

export async function knowledgeStats() {
  await ensureAiSchema();
  const config = await currentAiConfig();
  const model = config.embedding.model;
  const [docs] = await query<Record<string, string>>(
    `SELECT count(*) AS total, count(*) FILTER (WHERE status = 'indexed') AS indexed, count(*) FILTER (WHERE status = 'failed') AS failed,
       count(*) FILTER (WHERE status IN ('pending', 'indexing')) AS pending,
       count(*) FILTER (WHERE status = 'indexed' AND (embedding_model <> $1 OR embedding_version <> $2)) AS stale
     FROM clarivex."KnowledgeDocuments"`,
    [model, EMBEDDING_VERSION]
  );
  const [chunks] = await query<Record<string, string>>(
    `SELECT count(*) AS total, count(*) FILTER (WHERE embedding_model = $1 AND embedding_version = $2) AS active,
       pg_total_relation_size('clarivex."KnowledgeChunks"') AS chunk_bytes, pg_total_relation_size('clarivex."KnowledgeDocuments"') AS doc_bytes
     FROM clarivex."KnowledgeChunks"`,
    [model, EMBEDDING_VERSION]
  );
  const byNamespace = await query<{ namespace: string; documents: string; chunks: string }>(
    `SELECT namespace, count(*) AS documents, sum(chunk_count) AS chunks FROM clarivex."KnowledgeDocuments" GROUP BY namespace ORDER BY namespace`
  );
  const operations = await query<Record<string, unknown>>(
    `SELECT request_id, at, status, error_category, input_tokens, cost_usd, duration_ms, actual_model, correlation_id FROM clarivex."AiActivity"
     WHERE operation = 'embedding' ORDER BY at DESC LIMIT 20`
  );
  const [cost] = await query<{ cost: string | null; tokens: string | null }>(
    `SELECT sum(cost_usd) AS cost, sum(input_tokens) AS tokens FROM clarivex."AiActivity" WHERE operation = 'embedding' AND at > now() - interval '30 days'`
  );
  return {
    model,
    modelInfo: EMBEDDING_MODELS[model],
    version: EMBEDDING_VERSION,
    documents: { total: Number(docs.total), indexed: Number(docs.indexed), failed: Number(docs.failed), pending: Number(docs.pending), stale: Number(docs.stale) },
    vectors: { total: Number(chunks.total), active: Number(chunks.active) },
    storageBytes: Number(chunks.chunk_bytes) + Number(chunks.doc_bytes),
    byNamespace: byNamespace.map((r) => ({ namespace: r.namespace, documents: Number(r.documents), chunks: Number(r.chunks ?? 0) })),
    recentOperations: operations.map((o) => ({
      requestId: o.request_id as string,
      at: (o.at as Date).toISOString(),
      status: o.status as string,
      errorCategory: o.error_category as string | null,
      tokens: o.input_tokens as number | null,
      costUsd: o.cost_usd === null ? null : Number(o.cost_usd),
      durationMs: o.duration_ms as number,
      model: o.actual_model as string | null,
      correlationId: o.correlation_id as string | null,
    })),
    estimatedCost30dUsd: Number(cost.cost ?? 0),
    tokens30d: Number(cost.tokens ?? 0),
  };
}

// The controlled reindex after an embedding model change (or a failure): documents not on the active model and
// version, or failed, a batch at a time so a request never runs for long. Searches keep using the active model's
// chunks meanwhile; stale ones are ignored, never mixed in.
export async function reindexStale(userId: number, batch = 10): Promise<{ reindexed: number; failed: number; remaining: number }> {
  await ensureAiSchema();
  const config = await currentAiConfig();
  const ids = await query<{ id: string }>(
    `SELECT id FROM clarivex."KnowledgeDocuments" WHERE status <> 'indexing' AND (status IN ('failed', 'pending') OR embedding_model IS DISTINCT FROM $1 OR embedding_version IS DISTINCT FROM $2)
     ORDER BY created_at LIMIT $3`,
    [config.embedding.model, EMBEDDING_VERSION, Math.min(50, batch)]
  );
  let reindexed = 0;
  let failed = 0;
  for (const { id } of ids) {
    const doc = await indexDocument(id, userId).catch(() => null);
    if (doc?.status === 'indexed') reindexed++;
    else failed++;
  }
  const [{ n }] = await query<{ n: string }>(
    `SELECT count(*) AS n FROM clarivex."KnowledgeDocuments" WHERE status <> 'indexing' AND (status = 'pending' OR embedding_model IS DISTINCT FROM $1 OR embedding_version IS DISTINCT FROM $2)`,
    [config.embedding.model, EMBEDDING_VERSION]
  );
  await audit(userId, 'knowledge.reindex', null, { reindexed, failed, model: config.embedding.model });
  // Once nothing is left on an old model, its chunks are dropped
  if (Number(n) === 0) await query(`DELETE FROM clarivex."KnowledgeChunks" WHERE embedding_model <> $1 OR embedding_version <> $2`, [config.embedding.model, EMBEDDING_VERSION]);
  return { reindexed, failed, remaining: Number(n) };
}
