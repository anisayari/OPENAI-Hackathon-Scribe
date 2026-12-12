export type Project = Record<string, unknown>;
export const MAX_SCRIPT_BYTES = 850000;

export function isProject(value: unknown): value is Project {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && !/^__.*__$/.test(id);
}

export function projectUrl(project: Project) {
  if (validId(project.scriptId)) return '/doc?id=' + encodeURIComponent(project.scriptId);
  const draft = crypto.randomUUID();
  sessionStorage.setItem('scribe:draft:' + draft, JSON.stringify(project));
  return '/doc?draft=' + draft;
}

// Network chunks may split UTF-8 characters, SSE fields, line endings and
// JSON objects. Dispatch only a complete event, including the final one at EOF.
export async function readProject(response: Response, onVideo: (video: Project) => void): Promise<Project> {
  if (!response.ok || !response.body) throw new Error('Generation failed.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let input = '';
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      total += value?.length ?? 0;
      if (total > 8 * 1024 * 1024) throw new Error('Generation response is too large.');
      input += decoder.decode(value, { stream: !done });
      const frames = input.split(/\r?\n\r?\n/);
      input = done ? '' : frames.pop() || '';
      for (const frame of frames) {
        const payload = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).replace(/^ /, '')).join('\n');
        if (!payload || payload === '[DONE]') continue;
        const message: unknown = JSON.parse(payload);
        if (!isProject(message)) throw new Error('Invalid event.');
        if (message.type === 'youtube') onVideo(message);
        if (message.type === 'error') throw new Error('Generation failed.');
        if (message.type === 'final') {
          if (!isProject(message.content)) throw new Error('Missing document.');
          return message.content;
        }
      }
      if (done) throw new Error('Generation stopped before the document was complete.');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
