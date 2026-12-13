'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { Download, ImagePlus, LoaderCircle, Sparkles, X } from 'lucide-react';
import { IMAGE_FEATURE } from '@/lib/ai/features';
import { api, buttonClass, Card, Field, inputClass, Message, secondaryButtonClass, selectClass, StatusPill } from './primitives';

const endpoint = '/api/ai-management/images';

type ImageJob = {
  id: string;
  model: string;
  status: 'queued' | 'running' | 'success' | 'failed' | 'canceled';
  progress: number;
  durationMs: number;
  png?: string;
  error?: string;
};

function waitForPoll(signal: AbortSignal, delay: number) {
  return new Promise<void>(resolve => {
    const timer = window.setTimeout(finish, delay);
    function finish() {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish);
  });
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
}

export default function ImageGeneratorTab({ locked }: { locked: boolean }) {
  const [models, setModels] = useState<string[] | null>(null);
  const [discovery, setDiscovery] = useState(0);
  const [offline, setOffline] = useState('');
  const [model, setModel] = useState(IMAGE_FEATURE.defaultModel);
  const [prompt, setPrompt] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [job, setJob] = useState<ImageJob | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ url: string; prompt: string; model: string } | null>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<{ models: string[] }>(endpoint, { signal: controller.signal, cache: 'no-store' }).then(({ models }) => {
      if (controller.signal.aborted) return;
      setModels(models);
      if (models.length) setModel(current => models.includes(current) ? current : models[0]);
    }).catch(error => {
      if (!controller.signal.aborted) setOffline(error.message || 'Local image service unavailable.');
    });
    return () => controller.abort();
  }, [discovery]);

  useEffect(() => {
    const cancel = () => active.current?.abort();
    window.addEventListener('pagehide', cancel);
    return () => {
      window.removeEventListener('pagehide', cancel);
      cancel();
    };
  }, []);

  async function addImages(files: File[]) {
    if (images.length + files.length > 4) return setError('Choose up to four images in total.');
    if (files.some(file => !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 3 * 1024 * 1024)) {
      return setError('Choose PNG, JPEG or WebP images up to 3 MB each.');
    }
    setReading(true);
    setError('');
    try {
      const added = await Promise.all(files.map(readImage));
      setImages(current => [...current, ...added]);
    } catch {
      setError('Could not read the selected images.');
    } finally {
      setReading(false);
    }
  }

  async function generate() {
    if (active.current || locked || offline || reading || !models?.includes(model) || !prompt.trim()) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(true);
    setJob(null);
    setResult(null);
    setError('');
    let pendingUrl = '';
    try {
      let current = await api<ImageJob>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ prompt, model, images: images.map(image => image.split(',')[1]) }),
      });
      let failures = 0;
      while (current.status === 'queued' || current.status === 'running') {
        pendingUrl = `${endpoint}/${encodeURIComponent(current.id)}`;
        if (signal.aborted) return;
        setJob(current);
        await waitForPoll(signal, 1500 * 2 ** failures);
        if (signal.aborted) return;
        try {
          current = await api<ImageJob>(pendingUrl, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), cache: 'no-store' });
          failures = 0;
          setRetrying(false);
        } catch (error) {
          if (signal.aborted) return;
          const status = (error as { status?: number }).status;
          if (status && status < 500 && status !== 408 && status !== 429) throw error;
          if (++failures > 3) {
            setOffline('Lost contact with the local image service.');
            throw error;
          }
          setRetrying(true);
        }
      }
      pendingUrl = '';
      if (signal.aborted) return;
      setJob(current);
      if (current.status === 'success' && current.png) {
        setResult({ url: `data:image/png;base64,${current.png}`, prompt, model: current.model });
      } else if (current.status !== 'canceled') {
        setError(current.error || 'Generation failed.');
      }
    } catch (error) {
      if (!signal.aborted) {
        const message = error instanceof Error ? error.message : 'Generation failed.';
        const status = (error as { status?: number }).status;
        if (!pendingUrl && (!status || status >= 502)) setOffline(message);
        else setError(message);
      }
    } finally {
      if (pendingUrl) {
        try {
          const canceled = await api<ImageJob>(pendingUrl, { method: 'DELETE', keepalive: true, signal: AbortSignal.timeout(15000) });
          setJob(canceled);
          if (canceled.status === 'success' && canceled.png) {
            setResult({ url: `data:image/png;base64,${canceled.png}`, prompt, model: canceled.model });
          } else if (canceled.status !== 'canceled') {
            setError(canceled.error || 'Could not confirm cancellation.');
          }
        } catch {
          setError('Could not confirm cancellation. The local job may still be running.');
        }
      }
      active.current = null;
      setRetrying(false);
      setCanceling(false);
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Image Generator" description="Create a 1024 × 1024 PNG with a local model. No cloud fallback." actions={
        <StatusPill status={offline ? 'bad' : busy ? 'warn' : models ? 'ok' : 'unknown'}>
          {offline ? 'Offline' : canceling ? 'Canceling…' : busy ? 'Generating' : models ? 'Connected' : 'Connecting…'}
        </StatusPill>
      }>
        <form className="space-y-5" onSubmit={event => { event.preventDefault(); void generate(); }}>
          <Field label="Image model">
            <select className={selectClass} value={model} disabled={busy || !models?.length} onChange={event => setModel(event.target.value)}>
              {(models?.length ? models : [IMAGE_FEATURE.defaultModel]).map(name => <option key={name}>{name}</option>)}
            </select>
          </Field>
          {(offline || models?.length === 0) && <div className="space-y-2">
            <Message message={{ ok: false, text: offline || 'No Z-Image models found on the local Mac.' }} />
            <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => {
              setOffline('');
              setModels(null);
              setError('');
              setDiscovery(value => value + 1);
            }}>Retry connection</button>
          </div>}
          <Field label="Prompt">
            <textarea className={inputClass} rows={6} maxLength={2000} required disabled={busy} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="A turquoise ceramic teapot on a wooden table, soft morning light, film photography…" />
          </Field>
          <Field label="Starting images (optional)" hint="Up to four PNG, JPEG or WebP files, 3 MB each. Images are cropped to fill the canvas and tiled together if you add more than one.">
            <input className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:bg-powder-50 file:px-3 file:py-2 file:font-medium file:text-powder-700" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy || reading || images.length === 4} onChange={event => {
              void addImages(Array.from(event.target.files ?? []));
              event.target.value = '';
            }} />
          </Field>
          <div className="flex flex-wrap gap-3">
            {images.map((image, index) => (
              <div className="relative" key={index}>
                <Image unoptimized width={88} height={88} className="size-22 rounded-lg object-cover" src={image} alt={`Starting image ${index + 1}`} />
                <button type="button" disabled={busy} aria-label={`Remove image ${index + 1}`} className="absolute top-1 right-1 rounded-full bg-slate-900/80 p-1 text-white" onClick={() => setImages(images.filter((_, position) => position !== index))}><X size={14} /></button>
              </div>
            ))}
          </div>
          {error && <Message message={{ ok: false, text: error }} />}
          <div className="flex gap-2">
            <button className={buttonClass} disabled={locked || !!offline || busy || reading || !prompt.trim() || !models?.includes(model)}>
              <Sparkles size={16} /> {busy ? 'Generating…' : 'Generate image'}
            </button>
            {busy && <button type="button" className={secondaryButtonClass} disabled={canceling} onClick={() => {
              setCanceling(true);
              active.current?.abort();
            }}>{canceling ? 'Canceling…' : 'Cancel'}</button>}
          </div>
        </form>
      </Card>
      <Card title="Preview" actions={result && !busy && <a className={secondaryButtonClass} href={result.url} download={`${result.model}.png`}><Download size={16} /> Download PNG</a>}>
        <div role="status" className="aspect-square flex flex-col items-center justify-center gap-3 rounded-xl bg-slate-50 text-sm text-slate-500 overflow-hidden">
          {busy ? <>
            <LoaderCircle className="animate-spin text-powder-600" />
            {canceling ? 'Canceling…' : retrying ? 'Reconnecting…' : !job ? 'Submitting…' : job.status === 'queued' ? 'Queued' : `Generating with ${job.model}…`}
            {job && <>
              <progress aria-label="Generation progress" className="h-2 w-2/3 accent-powder-600" value={job.progress} max={100} />
              <span className="tabular-nums">{Math.round(job.progress)}% · {Math.floor(job.durationMs / 1000)}s elapsed</span>
            </>}
          </> : result ? (
            <Image unoptimized src={result.url} width={1024} height={1024} alt={result.prompt} />
          ) : <><ImagePlus size={36} />{job?.status === 'canceled' ? 'Generation canceled.' : 'Your image will appear here.'}</>}
        </div>
      </Card>
    </div>
  );
}
