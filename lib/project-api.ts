import { z } from 'zod';
import { validId, isProject, MAX_SCRIPT_BYTES, type Project } from './project-stream';

const id = z.string().refine(validId);
const editable = z.object({
  title: z.string().max(512).optional(),
  content: z.string().max(750000).optional(),
  targetDuration: z.number().finite().int().min(1).max(86400).optional(),
  script: z.union([z.string(), z.array(z.unknown()), z.record(z.unknown())]).optional(),
  storyline: z.union([z.array(z.unknown()), z.record(z.unknown())]).nullable().optional(),
  fullData: z.record(z.unknown()).optional(),
});

export const scriptId = id;
export const fields = editable.refine(data => Object.keys(data).length > 0);
export const operations = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('batch_update'),
    scripts: z.array(editable.extend({ id })).min(1).max(50),
  }),
  z.object({
    operation: z.literal('sync_session'),
    sessionId: id,
    agentData: z.union([z.array(z.unknown()), z.record(z.unknown())]),
    progress: z.number().min(0).max(100),
  }),
]);

export function pagination(url: string) {
  const params = new URL(url).searchParams;
  const number = (name: string, fallback: number, min: number, max: number) => {
    const value = params.get(name);
    if (value === null) return fallback;
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) throw new InvalidRequest();
    return Number(value);
  };
  return { limit: number('limit', 10, 1, 50), offset: number('offset', 0, 0, 500) };
}

class InvalidRequest extends Error {
  constructor(public status = 400) { super(); }
}

function inspect(value: unknown, depth = 0) {
  if (depth > 15) throw new InvalidRequest();
  if (Array.isArray(value)) {
    for (const item of value) {
      if (Array.isArray(item)) throw new InvalidRequest();
      inspect(item, depth + 1);
    }
  } else if (isProject(value)) {
    for (const [key, nested] of Object.entries(value)) {
      if (key === 'constructor' || key === 'prototype' || /^__.*__$/.test(key) || key.length > 500) {
        throw new InvalidRequest();
      }
      inspect(nested, depth + 1);
    }
  }
}

export async function readJson(request: Request, max = MAX_SCRIPT_BYTES): Promise<unknown> {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) throw new InvalidRequest(415);
  if (!request.body) throw new InvalidRequest();
  if (Number(request.headers.get('content-length')) > max) throw new InvalidRequest(413);
  const reader = request.body.getReader();
  const data: Buffer[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > max) {
        await reader.cancel().catch(() => undefined);
        throw new InvalidRequest(413);
      }
      data.push(Buffer.from(part.value));
    }
  } finally {
    reader.releaseLock();
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(data)));
  } catch {
    throw new InvalidRequest();
  }
  inspect(value);
  return value;
}

export function parseBatch(scripts: Array<Project & { id: string }>) {
  const seen = new Set<string>();
  return scripts.map(({ id, ...data }) => {
    if (!validId(id) || seen.has(id)) throw new InvalidRequest();
    seen.add(id);
    const patch = fields.parse(data);
    if (Buffer.byteLength(JSON.stringify(patch)) > MAX_SCRIPT_BYTES) throw new InvalidRequest(413);
    return { id, patch };
  });
}

function date(value: unknown) {
  const raw = isProject(value) && typeof value.toDate === 'function' ? value.toDate() : value;
  const time = typeof raw === 'string' || raw instanceof Date ? new Date(raw) : null;
  return time && Number.isFinite(time.getTime()) ? time.toISOString() : null;
}

export function serialize(id: string, data: Project) {
  // Put the canonical Firestore ID last, including on legacy documents.
  const createdAt = date(data.createdAt);
  return { ...data, id, createdAt, updatedAt: date(data.updatedAt) || createdAt };
}

export function json(value: object, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export function failure(error: unknown) {
  if (error instanceof InvalidRequest) return json({ error: 'Invalid request.' }, error.status);
  if (error instanceof z.ZodError) {
    return json({ error: 'Invalid script data.' }, 400);
  }
  if (isProject(error) && error.code === 5) return json({ error: 'Script missing.' }, 404);
  return json({ error: 'Could not access the workspace.' }, 503);
}
