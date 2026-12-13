import { NextResponse } from 'next/server';
import { availableImageModels, generateImage } from '@/lib/ai/gateway';
import { adminRoute, BodyError, errorResponse, readJson } from '@/lib/ai/routeHelpers';

export async function GET() {
  const context = await adminRoute({ rate: { name: 'image-models', perMinute: 30 } });
  if (context instanceof NextResponse) return context;
  try {
    return NextResponse.json({ models: await availableImageModels() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Could not connect to the Mac image service.');
  }
}

export async function POST(request: Request) {
  const context = await adminRoute({ ai: true, rate: { name: 'images', perMinute: 5 } });
  if (context instanceof NextResponse) return context;
  try {
    const { prompt, model, images = [] } = await readJson(request, 17 * 1024 * 1024);
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw new BodyError(400, 'Enter a prompt of up to 2,000 characters.');
    if (typeof model !== 'string' || !model || model.length > 255) throw new BodyError(400, 'Select an image model.');
    if (!Array.isArray(images) || images.length > 4 || images.some(image => typeof image !== 'string' || !image || image.length > 4 * 1024 * 1024)) {
      throw new BodyError(400, 'Upload up to four images, 3 MB each.');
    }
    const result = await generateImage({ prompt: prompt.trim(), model, images }, context.user.id, request.signal);
    return NextResponse.json(result, { status: 202, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, 'Could not generate the image.');
  }
}
