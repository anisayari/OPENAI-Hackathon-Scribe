import { validId } from './project-stream';

// This is a process-local progress channel. Keep subscribers independent
// so a reconnect cannot close or unregister the replacement connection.
type Channel = Set<ReadableStreamDefaultController<Uint8Array>>;
const target = globalThis as typeof globalThis & { scribeStreams?: Map<string, Channel> };
const channels = target.scribeStreams ??= new Map();
const encoder = new TextEncoder();

export function progressStream(id: string, signal: AbortSignal) {
  if (!validId(id)) throw new TypeError('Invalid session');
  let detach: () => void;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const subscribers = channels.get(id) ?? new Set();
      channels.set(id, subscribers);
      subscribers.add(controller);
      const timer = setInterval(() => {
        if ((controller.desiredSize ?? 0) > 0) controller.enqueue(encoder.encode(': ping\n\n'));
      }, 30000);
      function close() {
        detach();
        controller.close();
      }
      detach = () => {
        clearInterval(timer);
        signal.removeEventListener('abort', close);
        subscribers.delete(controller);
        if (!subscribers.size && channels.get(id) === subscribers) channels.delete(id);
      };
      if (signal.aborted) return close();
      signal.addEventListener('abort', close, { once: true });
      controller.enqueue(encoder.encode('data: {"type":"connected"}\n\n'));
    },
    cancel() { detach(); },
  }, { highWaterMark: 128 });
}

export function sendAgentEvent(id: string, kind: string, data: unknown) {
  const subscribers = channels.get(id);
  if (!subscribers || /[\r\n]/.test(kind)) return;
  const bytes = encoder.encode('event: ' + kind + '\ndata: ' + JSON.stringify(data) + '\n\n');
  for (const controller of subscribers) {
    if ((controller.desiredSize ?? 0) > 0) controller.enqueue(bytes);
  }
}

export function sendYouTubeEvent(id: string, kind: 'search' | 'captions' | 'analysis', data: object) {
  sendAgentEvent(id, 'youtube:' + kind, { timestamp: Date.now(), source: 'youtube-mcp', ...data });
}

export function sendMCPEvent(id: string, name: string, kind: string, data: object) {
  sendAgentEvent(id, 'mcp:' + name + ':' + kind, { timestamp: Date.now(), server: name, ...data });
}
