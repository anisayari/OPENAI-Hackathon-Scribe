import { progressStream } from '@/lib/agent-events';
import { validId } from '@/lib/project-stream';

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get('sessionId');
  if (!validId(id)) return Response.json({ error: 'Invalid session.' }, { status: 400 });
  return new Response(progressStream(id, request.signal), {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
