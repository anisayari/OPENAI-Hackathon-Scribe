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

// A stalled connection must release the editor. The server may have applied
// an interrupted write, so leave the backup and original precondition intact.
async function sendWrite(path: string, method: 'PUT' | 'POST', body: string, requestHeaders: HeadersInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(path, {
      method, body, headers: requestHeaders, signal: controller.signal,
      keepalive: method === 'PUT' && new Blob([body]).size < 60000,
    });
    const result = response.ok ? await response.json().catch(() => null) : null;
    if (controller.signal.aborted) throw new Error('Write timed out');
    return { response, result };
  } finally {
    clearTimeout(timer);
  }
}

// Compare canonical seconds.nanoseconds without floating-point rounding.
function advances(previous: string, next: string) {
  return next.length === previous.length ? next > previous : next.length > previous.length;
}

async function write(id: string, changes: Project, version?: Project): Promise<SyncState> {
  try {
    const requestHeaders = new Headers(headers);
    const previous = version?.revision;
    if (typeof previous === 'string') {
      requestHeaders.set('If-Match', '"' + previous + '"');
    }
    const { response, result } = await sendWrite('/api/scripts/' + id, 'PUT', JSON.stringify(changes), requestHeaders);
    if (response.status === 412) return 'stale';
    if (!response.ok || result?.success === false) return 'failed';
    if (version) {
      // A stale or replayed receipt cannot acknowledge the current write.
      if (typeof previous === 'string' &&
        (!isProject(result) || !versionedScript(result) || typeof result.revision !== 'string' ||
          !advances(previous, result.revision) || (result.id !== undefined && result.id !== id))) {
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
      // This iteration consumes changes that may have scheduled another
      // idle timer while the preceding write was in flight.
      clearTimeout(entry.timer);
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
        clearTimeout(entry.timer);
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
      const { result } = await sendWrite('/api/scripts', 'POST', JSON.stringify(data), headers);
      return result?.success === true && validId(result.id) ? result.id : null;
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

function removeIfCurrent(key: string, expected: string | null) {
  try {
    if (expected !== null && sessionStorage.getItem(key) === expected) sessionStorage.removeItem(key);
  } catch { /* The remote write already succeeded. */ }
}

// Capture the whole record, including its revision and conflict flag. An
// older request must not clear edits made after reopening the same draft.
export function clearDraftOnSave(key: string) {
  let expected: string | null = null;
  try { expected = sessionStorage.getItem(key); } catch { /* Optional storage. */ }
  return () => removeIfCurrent(key, expected);
}

export function stageDraft(
  id: string | null, key: string, storage: Project,
  snapshot: Pick<ScriptData, 'title' | 'content'>, state: DraftState,
  notify: (state: DraftState) => void,
) {
  let backup: string | null = null;
  let revision = storage.revision;
  function persist() {
    const current = JSON.stringify({
      ...storage, ...snapshot, ...(hasConflict(state) ? { conflict: true } : {}),
    });
    sessionStorage.setItem(key, current);
    backup = current;
    revision = storage.revision;
  }
  try { persist(); } catch { /* Continue editing in memory. */ }
  // Local edits can continue while the server is unreachable. The editor
  // checks a fresh server revision before enabling either kind of write.
  if (isOfflineDraft(state)) return notify(backup ? 'offline' : 'offline-unavailable');
  // A full or disabled browser store cannot authorize a remote overwrite.
  if (hasConflict(state)) return notify(backup ? 'stale' : 'stale-unavailable');
  if (!id) return notify(backup ? 'local' : 'unavailable');
  FirestoreSync.autoSave(id, snapshot, 1200, result => {
    // The previous queued write advanced the precondition. Persist that
    // exact revision before sending the next edit, even if it is interrupted.
    if (result === 'saving' && backup && revision !== storage.revision) {
      try {
        if (sessionStorage.getItem(key) === backup) persist();
      } catch {
        backup = null;
      }
    }
    if (result === 'saved') removeIfCurrent(key, backup);
    if (!backup && result === 'stale') return notify('stale-unavailable');
    notify(!backup && result === 'failed' ? 'unavailable' : result);
  }, storage);
}
