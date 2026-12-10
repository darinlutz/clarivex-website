import { query, transaction } from '../db';
import { defaultAiConfig, parseAiConfig, type AiConfig } from './config';
import { ensureAiSchema } from './schema';

// The AI Management settings, saved whole in clarivex."SiteSettings" (key ai_management) as { version, config }, so
// they survive restarts and deploys and apply on every server instance. Each save names the version it started from
// and is refused when someone saved in between (409), rather than silently overwriting their change. Read through a
// 3-second cache: the gateway reads them for every call.

const KEY = 'ai_management';
const CACHE_MS = 3_000;
const production = () => process.env.NODE_ENV === 'production';

export type StoredAiConfig = { version: number; config: AiConfig; updatedAt: string | null; updatedBy: string | null };

let cache: { at: number; value: StoredAiConfig } | null = null;

export class StaleConfigError extends Error {
  constructor(public current: number) {
    super('The settings were changed by someone else');
  }
}

export async function getAiConfig(options: { fresh?: boolean } = {}): Promise<StoredAiConfig> {
  if (!options.fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  await ensureAiSchema();
  const [row] = await query<{ value: string; updated_at: Date; user_name: string | null }>(
    `SELECT s.value, s.updated_at, u.user_name FROM clarivex."SiteSettings" s LEFT JOIN clarivex."Users" u ON u.id = s.updated_by WHERE s.key = $1`,
    [KEY]
  );
  let value: StoredAiConfig = { version: 0, config: defaultAiConfig(), updatedAt: null, updatedBy: null };
  if (row) {
    try {
      const parsed = JSON.parse(row.value) as { version?: number; config?: unknown };
      value = { version: Number(parsed.version) || 0, config: parseAiConfig(parsed.config, production()), updatedAt: row.updated_at.toISOString(), updatedBy: row.user_name };
    } catch (error) {
      // A damaged row: the defaults (Cloud mode), never something half-read
      console.error('AI Management settings are unreadable; using the defaults:', error);
    }
  }
  cache = { at: Date.now(), value };
  return value;
}

// The settings for an AI call. A failed read is the defaults rather than a failed call
export async function currentAiConfig(): Promise<AiConfig> {
  try {
    return (await getAiConfig()).config;
  } catch (error) {
    console.error('AI Management settings could not be read; using the defaults:', error);
    return defaultAiConfig();
  }
}

export async function saveAiConfig(raw: unknown, expectedVersion: number, userId: number, summary: Record<string, unknown>): Promise<StoredAiConfig> {
  await ensureAiSchema();
  const config = parseAiConfig(raw, production());
  await transaction(async (client) => {
    const { rows } = await client.query<{ value: string }>(`SELECT value FROM clarivex."SiteSettings" WHERE key = $1 FOR UPDATE`, [KEY]);
    let current = 0;
    try {
      current = rows[0] ? Number((JSON.parse(rows[0].value) as { version?: number }).version) || 0 : 0;
    } catch {
      current = 0;
    }
    if (current !== expectedVersion) throw new StaleConfigError(current);
    await client.query(
      `INSERT INTO clarivex."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [KEY, JSON.stringify({ version: current + 1, config }), userId]
    );
    await client.query(`INSERT INTO clarivex."AiAudit" (user_id, action, target, details) VALUES ($1, 'settings.save', $2, $3)`, [
      userId,
      `version ${current + 1}`,
      JSON.stringify(summary),
    ]);
  });
  cache = null;
  return getAiConfig({ fresh: true });
}

// Every destructive or security-relevant action (deletions, memory changes, settings), never with prompt text
export async function audit(userId: number | null, action: string, target: string | null, details: Record<string, unknown> = {}): Promise<void> {
  try {
    await ensureAiSchema();
    await query(`INSERT INTO clarivex."AiAudit" (user_id, action, target, details) VALUES ($1, $2, $3, $4)`, [userId, action, target?.slice(0, 300) ?? null, JSON.stringify(details)]);
  } catch (error) {
    console.error(`Audit log write failed (${action}):`, error);
  }
}

export async function recentAudit(limit = 50) {
  await ensureAiSchema();
  const rows = await query<{ at: Date; action: string; target: string | null; details: Record<string, unknown>; user_name: string | null }>(
    `SELECT a.at, a.action, a.target, a.details, u.user_name FROM clarivex."AiAudit" a LEFT JOIN clarivex."Users" u ON u.id = a.user_id ORDER BY a.at DESC LIMIT $1`,
    [Math.min(200, limit)]
  );
  return rows.map((r) => ({ at: r.at.toISOString(), action: r.action, target: r.target, details: r.details, user: r.user_name }));
}
