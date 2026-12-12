import { useEffect, useRef, useState } from 'react';
import type { RealtimeConnection } from '@elevenlabs/client';
import { api } from './primitives';

type Session = {
  abort: AbortController;
  connection?: RealtimeConnection;
  timer?: ReturnType<typeof setTimeout>;
  stopping?: boolean;
};

function release(session: Session) {
  clearTimeout(session.timer);
  session.abort.abort();
  session.connection?.close();
}

function append(draft: string, speech: string) {
  if (!speech.trim()) return draft;
  return draft + (draft && !/\s$/.test(draft) ? ' ' : '') + speech.trim();
}

export function useChatDictation(setInput: (value: string) => void, setError: (value: string) => void) {
  const [phase, setPhase] = useState<'idle' | 'starting' | 'listening' | 'finishing'>('idle');
  const active = useRef<Session | null>(null);

  useEffect(() => () => {
    const session = active.current;
    active.current = null;
    if (session) release(session);
  }, []);

  function finish(session: Session, error?: string) {
    if (active.current !== session) return;
    active.current = null;
    release(session);
    setPhase('idle');
    if (error) setError(error);
  }

  async function start(draft: string) {
    if (active.current) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Microphone access requires a supported browser on HTTPS or localhost.');
      return;
    }
    const session: Session = { abort: new AbortController() };
    active.current = session;
    setPhase('starting');
    setError('');
    try {
      const [{ token }, { Scribe, RealtimeEvents, CommitStrategy }] = await Promise.all([
        api<{ token: string }>('/api/ai-management/chat/dictation-token', { method: 'POST', signal: session.abort.signal }),
        import('@elevenlabs/client'),
      ]);
      if (active.current !== session) return;
      const connection = Scribe.connect({
        token, modelId: 'scribe_v2_realtime', commitStrategy: CommitStrategy.MANUAL,
        microphone: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      session.connection = connection;
      let committed = draft;
      connection.on(RealtimeEvents.AUDIO_STARTED, () => {
        if (active.current === session) setPhase('listening');
      });
      connection.on(RealtimeEvents.PARTIAL_TRANSCRIPT, ({ text }) => {
        if (active.current === session && text.trim()) setInput(append(committed, text));
      });
      connection.on(RealtimeEvents.COMMITTED_TRANSCRIPT, ({ text }) => {
        if (active.current !== session) return;
        committed = append(committed, text);
        if (text.trim()) setInput(committed);
        if (session.stopping) finish(session);
      });
      connection.on(RealtimeEvents.ERROR, () => finish(session, 'Dictation was interrupted. Check microphone permission and your ElevenLabs connection, then try again.'));
      connection.on(RealtimeEvents.CLOSE, () => finish(session, 'The dictation connection closed. You can restart the microphone.'));
    } catch (error) {
      finish(session, error instanceof Error ? error.message : 'Could not start dictation.');
    }
  }

  function stop() {
    const session = active.current;
    if (!session || session.stopping) return;
    const connection = session.connection;
    if (!connection || phase !== 'listening') return finish(session);
    session.stopping = true;
    setPhase('finishing');
    try {
      connection.mute();
      // Allow the last 4096-sample microphone buffer to reach Scribe before committing.
      session.timer = setTimeout(() => {
        try {
          connection.commit();
          session.timer = setTimeout(() => finish(session, 'Final transcription timed out. Review the draft before sending.'), 5000);
        } catch {
          finish(session, 'Could not finalize dictation. Review the draft before sending.');
        }
      }, 300);
    } catch {
      finish(session, 'Could not finalize dictation. Review the draft before sending.');
    }
  }

  return { phase, start, stop };
}
