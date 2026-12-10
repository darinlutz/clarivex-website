import { NextResponse } from 'next/server';
import { adminRoute, errorResponse, params, readJson } from '@/lib/ai/routeHelpers';
import { extractText, MAX_UPLOAD_BYTES, UnsupportedFileError } from '@/lib/knowledge/extractText';
import { addDocument, isKnowledgeNamespace, knowledgeStats, listDocuments } from '@/lib/knowledge/knowledge';

// GET: the Embeddings tab's status and a page of documents (?namespace, ?status, ?source, ?q, ?limit, ?offset)
export async function GET(request: Request) {
  const auth = await adminRoute({ rate: { name: 'knowledge', perMinute: 120 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const p = params(request);
    const [stats, documents] = await Promise.all([
      knowledgeStats(),
      listDocuments({ namespace: p.str('namespace', 20), status: p.str('status', 20), source: p.str('source', 20), q: p.str('q', 100), limit: p.num('limit'), offset: p.num('offset') }),
    ]);
    return NextResponse.json({ stats, documents }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Failed to load the knowledge base');
  }
}

// POST: a document, as a multipart upload (file, namespace, title?, metadata? as JSON) or JSON text
// ({ namespace, title, text, metadata? }); chunked and embedded at once with the active embedding model
export async function POST(request: Request) {
  const auth = await adminRoute({ ai: true, rate: { name: 'knowledge-write', perMinute: 20 } });
  if (auth instanceof NextResponse) return auth;
  try {
    const multipart = (request.headers.get('content-type') ?? '').includes('multipart/form-data');
    if (multipart) {
      if (Number(request.headers.get('content-length') ?? 0) > MAX_UPLOAD_BYTES + 64 * 1024) return NextResponse.json({ error: 'Files are limited to 10 MB' }, { status: 413 });
      const form = await request.formData();
      const file = form.get('file');
      const namespace = form.get('namespace');
      if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a file' }, { status: 400 });
      if (!isKnowledgeNamespace(namespace)) return NextResponse.json({ error: 'Choose a namespace' }, { status: 400 });
      if (file.size > MAX_UPLOAD_BYTES) return NextResponse.json({ error: 'Files are limited to 10 MB' }, { status: 413 });
      let metadata: Record<string, unknown> = {};
      const rawMeta = form.get('metadata');
      if (typeof rawMeta === 'string' && rawMeta.trim()) {
        try {
          const parsed = JSON.parse(rawMeta);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && JSON.stringify(parsed).length <= 4_000) metadata = parsed;
        } catch {
          return NextResponse.json({ error: 'Metadata must be a JSON object' }, { status: 400 });
        }
      }
      const extracted = await extractText(file.name, Buffer.from(await file.arrayBuffer()));
      const title = typeof form.get('title') === 'string' && (form.get('title') as string).trim() ? (form.get('title') as string) : file.name;
      const result = await addDocument({ namespace, title, source: 'upload', fileName: file.name, mimeType: extracted.mimeType, sizeBytes: file.size, content: extracted.text, metadata: extracted.pages ? { ...metadata, pages: extracted.pages } : metadata, userId: auth.user.id });
      return NextResponse.json(result, { status: result.duplicate ? 200 : 201 });
    }
    const b = await readJson(request, 2_200_000);
    if (!isKnowledgeNamespace(b.namespace)) return NextResponse.json({ error: 'Choose a namespace' }, { status: 400 });
    if (typeof b.text !== 'string' || !b.text.trim()) return NextResponse.json({ error: 'Add some text' }, { status: 400 });
    const title = typeof b.title === 'string' && b.title.trim() ? b.title : b.text.trim().slice(0, 60);
    const metadata = b.metadata && typeof b.metadata === 'object' && !Array.isArray(b.metadata) && JSON.stringify(b.metadata).length <= 4_000 ? (b.metadata as Record<string, unknown>) : {};
    const result = await addDocument({ namespace: b.namespace, title, source: 'text', content: b.text, metadata, userId: auth.user.id });
    return NextResponse.json(result, { status: result.duplicate ? 200 : 201 });
  } catch (error) {
    if (error instanceof UnsupportedFileError) return NextResponse.json({ error: error.message }, { status: 415 });
    return errorResponse(error, 'Failed to add the document');
  }
}
