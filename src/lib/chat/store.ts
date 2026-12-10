import { query, transaction } from '../db';
import { isModelFor, isProvider, type Provider } from '../ai/catalog';
import { ensureAiSchema } from '../ai/schema';
import { audit } from '../ai/settings';

// AI Chat's conversations and messages (clarivex."AiConversations", "AiMessages"; docs/ai-management.md). Every read and
// write takes the signed-in user's ID and checks the conversation is theirs, so one Admin never sees another's
// conversations. Temporary chats never reach these tables.

export type Attachment = { name: string; size: number; type: string };
export type MessageContext = {
  memories: { id: string; title: string; namespace: string; score: number }[];
  chunks: { documentId: string; title: string; namespace: string; ordinal: number; similarity: number }[];
  memoryStatus: string;
  notes: string[];
};

export type MessageView = {
  id: string;
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  status: 'complete' | 'stopped' | 'failed';
  attachments: Attachment[];
  requestId: string | null;
  provider: string | null;
  model: string | null;
  execution: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  durationMs: number | null;
  failover: boolean;
  context: MessageContext | null;
  createdAt: string;
};

export type ConversationView = {
  id: string;
  title: string;
  systemInstructions: string;
  model: { provider: Provider; model: string } | null;
  useMemory: boolean;
  saveMemories: boolean;
  useKnowledge: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
};

const toConversation = (r: Record<string, unknown>): ConversationView => ({
  id: r.id as string,
  title: r.title as string,
  systemInstructions: r.system_instructions as string,
  model: isProvider(r.model_provider) && isModelFor(r.model_provider, r.model_name) ? { provider: r.model_provider, model: r.model_name as string } : null,
  useMemory: r.use_memory as boolean,
  saveMemories: r.save_memories as boolean,
  useKnowledge: r.use_knowledge as boolean,
  archived: r.archived_at !== null,
  createdAt: (r.created_at as Date).toISOString(),
  updatedAt: (r.updated_at as Date).toISOString(),
});

const toMessage = (r: Record<string, unknown>): MessageView => ({
  id: r.id as string,
  seq: r.seq as number,
  role: r.role as 'user' | 'assistant',
  content: r.content as string,
  status: r.status as MessageView['status'],
  attachments: (r.attachments as Attachment[]) ?? [],
  requestId: r.request_id as string | null,
  provider: r.provider as string | null,
  model: r.model as string | null,
  execution: r.execution as string | null,
  inputTokens: r.input_tokens as number | null,
  outputTokens: r.output_tokens as number | null,
  costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
  durationMs: r.duration_ms as number | null,
  failover: r.failover as boolean,
  context: (r.context as MessageContext | null) ?? null,
  createdAt: (r.created_at as Date).toISOString(),
});

export class ChatNotFoundError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listConversations(userId: number, f: { q?: string; archived?: boolean; limit?: number }) {
  await ensureAiSchema();
  const params: unknown[] = [userId, f.archived === true];
  let search = '';
  if (f.q?.trim()) {
    params.push(`%${f.q.trim().slice(0, 100).replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
    search = `AND (c.title ILIKE $3 OR EXISTS (SELECT 1 FROM clarivex."AiMessages" m WHERE m.conversation_id = c.id AND m.content ILIKE $3))`;
  }
  const rows = await query(
    `SELECT c.* FROM clarivex."AiConversations" c WHERE c.user_id = $1 AND (c.archived_at IS NOT NULL) = $2 ${search}
     ORDER BY c.updated_at DESC LIMIT ${Math.min(200, Math.max(1, f.limit ?? 100))}`,
    params
  );
  return rows.map(toConversation);
}

export async function createConversation(userId: number, input: Partial<Pick<ConversationView, 'title' | 'systemInstructions' | 'model' | 'useMemory' | 'saveMemories' | 'useKnowledge'>>) {
  await ensureAiSchema();
  const [row] = await query(
    `INSERT INTO clarivex."AiConversations" (user_id, title, system_instructions, model_provider, model_name, use_memory, save_memories, use_knowledge)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [
      userId,
      (input.title ?? 'New conversation').slice(0, 120),
      (input.systemInstructions ?? '').slice(0, 8_000),
      input.model?.provider ?? null,
      input.model?.model ?? null,
      input.useMemory ?? true,
      input.saveMemories ?? false,
      input.useKnowledge ?? true,
    ]
  );
  return toConversation(row);
}

export async function getConversation(userId: number, id: string): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
  await ensureAiSchema();
  if (!UUID.test(id)) throw new ChatNotFoundError();
  const [row] = await query(`SELECT * FROM clarivex."AiConversations" WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!row) throw new ChatNotFoundError();
  const messages = await query(`SELECT * FROM clarivex."AiMessages" WHERE conversation_id = $1 ORDER BY seq`, [id]);
  return { conversation: toConversation(row), messages: messages.map(toMessage) };
}

export async function updateConversation(
  userId: number,
  id: string,
  patch: Partial<{ title: string; systemInstructions: string; model: { provider: Provider; model: string } | null; useMemory: boolean; saveMemories: boolean; useKnowledge: boolean; archived: boolean }>
) {
  await ensureAiSchema();
  if (!UUID.test(id)) throw new ChatNotFoundError();
  const sets: string[] = [];
  const params: unknown[] = [id, userId];
  const set = (column: string, value: unknown) => {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  };
  if (typeof patch.title === 'string' && patch.title.trim()) set('title', patch.title.trim().slice(0, 120));
  if (typeof patch.systemInstructions === 'string') set('system_instructions', patch.systemInstructions.slice(0, 8_000));
  if (patch.model !== undefined) {
    set('model_provider', patch.model?.provider ?? null);
    set('model_name', patch.model?.model ?? null);
  }
  if (typeof patch.useMemory === 'boolean') set('use_memory', patch.useMemory);
  if (typeof patch.saveMemories === 'boolean') set('save_memories', patch.saveMemories);
  if (typeof patch.useKnowledge === 'boolean') set('use_knowledge', patch.useKnowledge);
  if (typeof patch.archived === 'boolean') sets.push(`archived_at = ${patch.archived ? 'now()' : 'NULL'}`);
  if (!sets.length) return (await getConversation(userId, id)).conversation;
  const [row] = await query(`UPDATE clarivex."AiConversations" SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING *`, params);
  if (!row) throw new ChatNotFoundError();
  return toConversation(row);
}

export async function deleteConversation(userId: number, id: string) {
  await ensureAiSchema();
  if (!UUID.test(id)) throw new ChatNotFoundError();
  const [row] = await query<{ title: string }>(`DELETE FROM clarivex."AiConversations" WHERE id = $1 AND user_id = $2 RETURNING title`, [id, userId]);
  if (!row) throw new ChatNotFoundError();
  await audit(userId, 'chat.delete', id, {});
}

export async function appendMessage(
  conversationId: string,
  m: Omit<MessageView, 'id' | 'seq' | 'createdAt' | 'attachments' | 'context'> & { attachments?: Attachment[]; context?: MessageContext | null }
): Promise<MessageView> {
  return transaction(async (client) => {
    await client.query(`SELECT 1 FROM clarivex."AiConversations" WHERE id = $1 FOR UPDATE`, [conversationId]);
    const { rows } = await client.query(
      `INSERT INTO clarivex."AiMessages" (conversation_id, seq, role, content, status, attachments, request_id, provider, model, execution, input_tokens, output_tokens, cost_usd, duration_ms, failover, context)
       VALUES ($1, (SELECT coalesce(max(seq), 0) + 1 FROM clarivex."AiMessages" WHERE conversation_id = $1), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
      [
        conversationId,
        m.role,
        m.content,
        m.status,
        JSON.stringify(m.attachments ?? []),
        m.requestId,
        m.provider,
        m.model,
        m.execution,
        m.inputTokens,
        m.outputTokens,
        m.costUsd,
        m.durationMs,
        m.failover,
        m.context ? JSON.stringify(m.context) : null,
      ]
    );
    await client.query(`UPDATE clarivex."AiConversations" SET updated_at = now() WHERE id = $1`, [conversationId]);
    return toMessage(rows[0]);
  });
}

// Edit and resubmit, or regenerate: everything from this message on goes
export async function truncateFrom(conversationId: string, seq: number) {
  await query(`DELETE FROM clarivex."AiMessages" WHERE conversation_id = $1 AND seq >= $2`, [conversationId, seq]);
}

export function conversationMarkdown(c: ConversationView, messages: MessageView[]): string {
  const lines = [`# ${c.title}`, '', `Exported ${new Date().toISOString()} from Clarivex AI Chat.`, ''];
  if (c.systemInstructions) lines.push('**System instructions:**', '', c.systemInstructions, '');
  for (const m of messages) {
    const who = m.role === 'user' ? 'You' : `Assistant${m.model ? ` (${m.provider}: ${m.model})` : ''}`;
    lines.push(`## ${who} — ${m.createdAt}`, '');
    if (m.attachments.length) lines.push(`_Attachments: ${m.attachments.map((a) => a.name).join(', ')}_`, '');
    lines.push(m.content, '');
  }
  return lines.join('\n');
}
