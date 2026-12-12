import { provider } from '@/lib/advanced-agents/openai-client';

export async function POST(request: Request) {
  const maxBytes = 20 * 1024 * 1024;
  if (Number(request.headers.get('content-length')) > maxBytes + 65536) {
    return Response.json({ error: 'Recording too large.' }, { status: 413 });
  }
  try {
    const file = (await request.formData()).get('audio');
    if (!file || typeof file === 'string' || !file.type.startsWith('audio/') || !file.size) {
      return Response.json({ error: 'An audio recording is required.' }, { status: 400 });
    }
    if (file.size > maxBytes) return Response.json({ error: 'Recording too large.' }, { status: 413 });
    const text = await provider().audio.transcriptions.create({ model: 'whisper-1', file, response_format: 'text' });
    return Response.json({ text }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return Response.json({ error: 'Could not transcribe this recording.' }, { status: 502 });
  }
}
