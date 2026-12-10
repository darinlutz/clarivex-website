import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runPythonJson } from '../ragRoute';

// The text of an uploaded knowledge base file (docs/ai-management.md, Embeddings). Only these types, recognized by
// extension and checked by content: plain text, Markdown, CSV, JSON, HTML and XML are read as UTF-8 (HTML's tags and
// scripts removed), PDFs through src/pdf_text.py (PyPDF2, already in the image). Nothing is executed or rendered, and
// the PDF's temporary copy is deleted straight after.

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const TEXT_TYPES: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.xml': 'application/xml',
  '.log': 'text/plain',
};

export const SUPPORTED_EXTENSIONS = [...Object.keys(TEXT_TYPES), '.pdf'];

export class UnsupportedFileError extends Error {}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n');
}

export async function extractText(fileName: string, bytes: Buffer): Promise<{ text: string; mimeType: string; pages?: number }> {
  const ext = path.extname(fileName).toLowerCase();
  if (bytes.length > MAX_UPLOAD_BYTES) throw new UnsupportedFileError('Files are limited to 10 MB');
  if (ext === '.pdf') {
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new UnsupportedFileError('That file is not a PDF');
    const dir = await mkdtemp(path.join(tmpdir(), 'clarivex-kb-'));
    try {
      const file = path.join(dir, 'upload.pdf');
      await writeFile(file, bytes);
      const out = await runPythonJson<{ text?: string; pages?: number; error?: string }>('pdf_text.py', { path: file }, 60_000);
      return { text: out.text ?? '', mimeType: 'application/pdf', pages: out.pages };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const mimeType = TEXT_TYPES[ext];
  if (!mimeType) throw new UnsupportedFileError(`Supported files: ${SUPPORTED_EXTENSIONS.join(', ')}`);
  // A text file has no NUL bytes; anything with them is binary under a text name
  if (bytes.includes(0)) throw new UnsupportedFileError('That file is not text');
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return { text: mimeType === 'text/html' ? htmlToText(text) : text, mimeType };
}
