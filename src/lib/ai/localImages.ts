import { z } from 'zod';
import type { AiConfig } from './config';
import { GatewayError, imageFetch } from './localGateway';

export type ImageRequest = { prompt: string; model: string; images: string[] };

const modelName = z.string().min(1).max(255);
const catalog = z.object({ models: z.array(modelName) });
const job = z.object({
  id: z.uuidv4(), model: modelName, status: z.enum(['queued', 'running', 'success', 'failed', 'canceled']),
  progress: z.number().min(0).max(100), durationMs: z.number().nonnegative(),
  png: z.string().startsWith('iVBORw0KGgo').optional(), error: z.string().max(200).optional(),
});

async function imageResponse(response: Response) {
  const data = await response.json().catch(() => null);
  if (response.ok) return data;
  if (response.status === 401 || response.status === 403 || response.status < 400) {
    throw new GatewayError(502, 'imageAuth', 'The local AI gateway refused access. Check the service token and signing secret.');
  }
  if ([400, 404, 409, 413, 429].includes(response.status) && typeof data?.error === 'string') {
    throw new GatewayError(response.status, 'imageRequest', data.error.slice(0, 200));
  }
  throw new GatewayError(503, 'imageOffline', 'The Mac image service is unavailable. Check the gateway and image worker.');
}

export async function imageModels(config: AiConfig) {
  const result = catalog.safeParse(await imageResponse(await imageFetch(config, 'models', 'GET')));
  if (!result.success) throw new GatewayError(502, 'imageCatalog', 'The Mac returned an invalid image catalog.');
  return result.data.models;
}

export async function imageJob(config: AiConfig, id: string, action: ImageRequest | 'GET' | 'DELETE') {
  if (!z.uuidv4().safeParse(id).success) throw new GatewayError(400, 'imageId', 'Invalid image job ID.');
  const response = typeof action === 'string'
    ? await imageFetch(config, `jobs/${id}`, action)
    : await imageFetch(config, 'generations', 'POST', JSON.stringify({ ...action, id }));
  const result = job.safeParse(await imageResponse(response));
  if (!result.success || result.data.id !== id || (result.data.status === 'success' && !result.data.png)) {
    throw new GatewayError(502, 'imageJob', 'The Mac returned an invalid image job.');
  }
  return result.data;
}
