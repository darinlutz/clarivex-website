import { NextResponse } from 'next/server';
import { adminRoute, errorResponse } from '@/lib/ai/routeHelpers';
import { effectivePolicy } from '@/lib/ai/routing';
import { getAiConfig } from '@/lib/ai/settings';

export async function POST() {
  const auth = await adminRoute({ ai: true, rate: { name: 'chat-dictation', perMinute: 12 } });
  if (auth instanceof NextResponse) return auth;

  try {
    const { config } = await getAiConfig({ fresh: true });
    if (!config.features.chat.enabled || effectivePolicy(config, 'chat') === 'localOnly') {
      return NextResponse.json({ error: 'ElevenLabs dictation requires cloud access for AI Chat.' }, { status: 409 });
    }
    const key = process.env.ELEVEN_LABS_API_KEY || process.env.ELEVENLABS_API_KEY;
    if (!key) return NextResponse.json({ error: 'ElevenLabs dictation is not configured.' }, { status: 503 });
    const response = await fetch('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe', {
      method: 'POST',
      headers: { 'xi-api-key': key },
      signal: AbortSignal.timeout(10000),
    });
    const token = response.ok && (await response.json()).token;
    if (typeof token !== 'string' || !token) {
      return NextResponse.json({ error: 'ElevenLabs could not authorize dictation. Check the API key and its speech-to-text access.' }, { status: 502 });
    }
    return NextResponse.json({ token }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Could not start ElevenLabs dictation.');
  }
}
