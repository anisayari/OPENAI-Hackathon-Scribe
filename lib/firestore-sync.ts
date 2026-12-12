import { isProject, validId, type Project } from './project-stream';

export type ScriptData = Project & { id?: string; title: string; content: string; targetDuration?: number };
export type Changes = Partial<Pick<ScriptData, 'title' | 'content' | 'targetDuration'>>;
export type SyncState = 'pending' | 'saving' | 'saved' | 'failed' | 'stale';
export type DraftState = SyncState | 'local' | 'unavailable' | 'stale-unavailable'
  | 'offline' | 'offline-unavailable' | 'recovered';
type Listener = (status: SyncState) => void;

export function hasConflict(state: DraftState) {
  return state === 'stale' || state === 'stale-unavailable';
}

export function isOfflineDraft(state: DraftState) {
  return state === 'offline' || state === 'offline-unavailable';
}

// The editor must never fall back to an unconditional write after a failed
// read or an incomplete response. Other, read-only API clients can still
// consume legacy scripts without a revision.
export function versionedScript(value: Project | null): Project | null {
  if (!value || typeof value.revision !== 'string') return null;
  const match = /^(0|[1-9]\d{0,11})\.\d{9}$/.exec(value.revision);
  return match && Number(match[1]) <= 253402300799 ? value : null;
}

// A pending workspace edit stores the title and body, not the full project.
// Empty strings can be deliberate edits. Reject partial or malformed records
// instead of substituting blank fields in a subsequent PUT.
export function pendingDraft(value: unknown): Project | null {
  if (!isProject(value) || typeof value.title !== 'string' || typeof value.content !== 'string') return null;
  return {
    title: value.title, content: value.content,
    revision: value.revision, updatedAt: value.updatedAt, conflict: value.conflict === true,
  };
}

export function reconnectedState(saved: Project, draft: Project, storageFailed: boolean): DraftState {
  if (draft.conflict === true || !versionedScript(draft) || draft.revision !== saved.revision) {
    return storageFailed ? 'stale-unavailable' : 'stale';
  }
  return storageFailed ? 'unavailable' : 'recovered';
}

export function recoveredState(saved: Project, draft: Project): DraftState {
  if (draft.conflict === true) return 'stale';
  const matches = typeof draft.revision === 'string'
    ? draft.revision === saved.revision
    : draft.updatedAt != null && draft.updatedAt === saved.updatedAt;
  return matches ? 'failed' : 'stale';
}

interface Pending {
  version?: Project;
  changes: Changes;
  timer?: ReturnType<typeof setTimeout>;
  inFlight?: Promise<boolean>;
  listener?: Listener;
}

const headers = { 'Content-Type': 'application/json' };
const pending = new Map<string, Pending>();
const deleting = new Set<string>();

function schedule(id: string, changes: Changes, delay = 2000, listener?: Listener, version?: Project) {
  if (!validId(id) || deleting.has(id)) return;
  const entry: Pending = pending.get(id) ?? { changes: {} };
  pending.set(id, entry);
  entry.listener = listener ?? entry.listener;
  entry.version ??= version;
  Object.assign(entry.changes, changes);
  entry.listener?.('pending');
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => { void flush(id); }, delay);
}

async function write(id: string, changes: Project, version?: Project): Promise<SyncState> {
  const body = JSON.stringify(changes);
  try {
    const requestHeaders = new Headers(headers);
    if (typeof version?.revision === 'string') {
      requestHeaders.set('If-Match', '"' + version.revision + '"');
    }
    const response = await fetch('/api/scripts/' + id, {
      method: 'PUT', headers: requestHeaders, body, keepalive: new Blob([body]).size < 60000,
    });
    if (response.status === 412) return 'stale';
    if (!response.ok) return 'failed';
    if (version) {
      const result = await response.json().catch(() => null);
      // A proxy can return HTML or a partial response with status 200.
      // Keep the draft and the old precondition until a write is acknowledged.
      if (typeof version.revision === 'string' &&
        (!isProject(result) || !versionedScript(result) || (result.id !== undefined && result.id !== id))) {
        return 'failed';
      }
      if (typeof result?.revision === 'string') {
        version.revision = result.revision;
        version.updatedAt = result.updatedAt;
      }
    }
    return 'saved';
  } catch {
    return 'failed';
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
      const state = await write(id, current, entry.version);
      if (state === 'stale') {
        // Even visibilitychange or pagehide must not retry a conflict. The
        // latest draft remains in the editor and its per-tab recovery store.
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.listener?.('stale');
        return false;
      }
      if (state !== 'saved') {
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

  static async loadForEditing(id: string, signal: AbortSignal): Promise<Project | null> {
    // A stalled connection must eventually release a recoverable local draft.
    if (signal.aborted) return null;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 15000);
    try {
      const result = await FirestoreSync.loadScript(id, controller.signal);
      return controller.signal.aborted ? null : versionedScript(result);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }

  static async updateScript(id: string, changes: Changes, version?: Project, listener?: Listener) {
    if (!validId(id) || deleting.has(id)) return false;
    schedule(id, changes, 2000, listener, version);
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
    sessionStorage.setItem(key, JSON.stringify({
      ...storage, ...snapshot, ...(hasConflict(state) ? { conflict: true } : {}),
    }));
  } catch {
    backup = false;
  }
  // Local edits can continue while the server is unreachable. The editor
  // checks a fresh server revision before enabling either kind of write.
  if (isOfflineDraft(state)) return notify(backup ? 'offline' : 'offline-unavailable');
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
    if (!backup && result === 'stale') return notify('stale-unavailable');
    notify(!backup && result === 'failed' ? 'unavailable' : result);
  }, storage);
}
