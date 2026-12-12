import { isProject, validId, type Project } from './project-stream';

export type ScriptData = Project & { id?: string; title: string; content: string; targetDuration?: number };
export type Changes = Partial<Pick<ScriptData, 'title' | 'content' | 'targetDuration'>>;
export type SyncState = 'pending' | 'saving' | 'saved' | 'failed';
export type DraftState = SyncState | 'local' | 'stale' | 'unavailable' | 'stale-unavailable';
type Listener = (status: SyncState) => void;

export function hasConflict(state: DraftState) {
  return state === 'stale' || state === 'stale-unavailable';
}

interface Pending {
  changes: Changes;
  timer?: ReturnType<typeof setTimeout>;
  inFlight?: Promise<boolean>;
  listener?: Listener;
}

const headers = { 'Content-Type': 'application/json' };
const pending = new Map<string, Pending>();
const deleting = new Set<string>();

function schedule(id: string, changes: Changes, delay = 2000, listener?: Listener) {
  if (!validId(id) || deleting.has(id)) return;
  const entry: Pending = pending.get(id) ?? { changes: {} };
  pending.set(id, entry);
  entry.listener = listener ?? entry.listener;
  Object.assign(entry.changes, changes);
  entry.listener?.('pending');
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => { void flush(id); }, delay);
}

async function write(id: string, changes: Project) {
  const body = JSON.stringify(changes);
  try {
    const response = await fetch('/api/scripts/' + id, {
      method: 'PUT', headers, body, keepalive: new Blob([body]).size < 60000,
    });
    return response.ok;
  } catch {
    return false;
  }
}

// A document has at most one write in flight. A failed patch is retained under
// newer edits, so a retry never overwrites newer text with the old snapshot.
async function flush(id: string): Promise<boolean> {
  const entry = pending.get(id);
  if (!entry || deleting.has(id)) return !entry;
  clearTimeout(entry.timer);
  if (entry.inFlight) return entry.inFlight;
  entry.inFlight = (async () => {
    while (Object.keys(entry.changes).length) {
      const current = entry.changes;
      entry.changes = {};
      entry.listener?.('saving');
      if (!await write(id, current)) {
        entry.changes = { ...current, ...entry.changes };
        entry.listener?.('failed');
        return false;
      }
    }
    clearTimeout(entry.timer);
    entry.listener?.('saved');
    pending.delete(id);
    return true;
  })().finally(() => { entry.inFlight = undefined; });
  return entry.inFlight;
}

export class FirestoreSync {
  static autoSave = schedule;
  static flush = flush;
  static hasPending(id: string) { return pending.has(id); }

  static async saveScript(data: Project): Promise<string | null> {
    try {
      const response = await fetch('/api/scripts', { method: 'POST', headers, body: JSON.stringify(data) });
      const result = response.ok && await response.json();
      return validId(result?.id) ? result.id : null;
    } catch {
      return null;
    }
  }

  static async loadScript(id: string, signal?: AbortSignal): Promise<Project | null> {
    if (!validId(id)) return null;
    try {
      const response = await fetch('/api/scripts/' + id, { signal, cache: 'no-store' });
      const result = response.ok && await response.json();
      return isProject(result) && result.id === id ? result : null;
    } catch {
      return null;
    }
  }

  static async updateScript(id: string, changes: Changes) {
    if (!validId(id) || deleting.has(id)) return false;
    schedule(id, changes);
    return flush(id);
  }

  static async deleteScript(id: string) {
    if (!validId(id) || deleting.has(id)) return false;
    deleting.add(id);
    const entry = pending.get(id);
    clearTimeout(entry?.timer);
    try {
      await entry?.inFlight;
      const response = await fetch('/api/scripts/' + id, { method: 'DELETE' });
      if (response.ok) pending.delete(id);
      return response.ok;
    } catch {
      return false;
    } finally {
      deleting.delete(id);
      if (pending.has(id)) void flush(id);
    }
  }

  static async listScripts(limit = 10, offset = 0): Promise<Project[]> {
    const response = await fetch('/api/scripts?limit=' + limit + '&offset=' + offset, { cache: 'no-store' });
    if (!response.ok) throw new Error('Cannot load scripts.');
    const { scripts } = await response.json();
    if (!Array.isArray(scripts)) throw new Error('Invalid script list.');
    return scripts.filter(script => isProject(script) && validId(script.id));
  }

  static async batchUpdate(scripts: ScriptData[]) {
    if (!scripts.length || scripts.some(s => !validId(s.id) || deleting.has(s.id))) return false;
    try {
      if (!(await Promise.all(scripts.map(s => flush(s.id!)))).every(Boolean)) return false;
      return (await fetch('/api/scripts/sync', {
        method: 'POST', headers, body: JSON.stringify({ operation: 'batch_update', scripts }),
      })).ok;
    } catch {
      return false;
    }
  }
}

export function useFirestoreSync() {
  return FirestoreSync;
}

export function stageDraft(
  id: string | null, key: string, storage: Project,
  snapshot: Pick<ScriptData, 'title' | 'content'>, state: DraftState,
  notify: (state: DraftState) => void,
) {
  let backup = true;
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...storage, ...snapshot }));
  } catch {
    backup = false;
  }
  // A full or disabled browser store cannot authorize a remote overwrite.
  if (hasConflict(state)) return notify(backup ? 'stale' : 'stale-unavailable');
  if (!id) return notify(backup ? 'local' : 'unavailable');
  FirestoreSync.autoSave(id, snapshot, 1200, result => {
    if (result === 'saved') {
      try {
        const stored = JSON.parse(sessionStorage.getItem(key) || 'null');
        if (stored?.content === snapshot.content && stored?.title === snapshot.title) sessionStorage.removeItem(key);
      } catch { /* The remote write already succeeded. */ }
    }
    notify(!backup && result === 'failed' ? 'unavailable' : result);
  });
}
