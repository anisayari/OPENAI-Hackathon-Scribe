const test = require('node:test');
const assert = require('node:assert/strict');
const { FirestoreSync, stageDraft, hasConflict, recoveredState } = require('../.test-output/lib/firestore-sync.js');

function fakeStorage(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const store = new Map();
  const storage = {
    full: true,
    setItem(key, value) {
      if (this.full) throw new DOMException('Full', 'QuotaExceededError');
      store.set(key, value);
    },
    getItem: key => store.get(key) ?? null,
    removeItem: key => store.delete(key),
  };
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  });
  return storage;
}

test('a storage failure and later recovery never authorize an overwrite of newer server edits', async t => {
  const storage = fakeStorage(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const key = 'scribe:pending:conflict';
  let state = 'stale';
  async function edit(content) {
    stageDraft('conflict', key, { updatedAt: 'original' }, { title: 'Draft', content },
      state, next => { state = next; });
    assert.equal(hasConflict(state), true);
    assert.equal(FirestoreSync.hasPending('conflict'), false);
    await FirestoreSync.flush('conflict');
    assert.equal(fetch.mock.callCount(), 0);
  }
  await edit('A');
  assert.equal(state, 'stale-unavailable');
  await edit('AB');
  storage.full = false;
  await edit('ABC');
  assert.equal(state, 'stale');
  assert.deepEqual(JSON.parse(storage.getItem(key)), { updatedAt: 'original', title: 'Draft', content: 'ABC', conflict: true });
});

test('ordinary edits can still sync when the browser store is full', async t => {
  fakeStorage(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const states = [];
  const snapshot = { title: 'Draft', content: 'Edited' };
  stageDraft('normal', 'scribe:pending:normal', {}, snapshot, 'saved', state => states.push(state));
  assert.equal(await FirestoreSync.flush('normal'), true);
  assert.deepEqual(states, ['pending', 'saving', 'saved']);
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body), snapshot);
});

test('typing after recovery cannot erase the conflict on a second reload', async t => {
  const storage = fakeStorage(t);
  storage.full = false;
  const key = 'scribe:pending:reopen';
  const remote = { updatedAt: 'newer', revision: '1700000000.000002000' };
  const draft = { updatedAt: 'older', title: 'Recovered', content: 'Draft' };
  const state = recoveredState(remote, draft);
  assert.equal(state, 'stale');
  stageDraft('reopen', key, remote, { ...draft, content: 'Edited' }, state, () => {});
  const updated = JSON.parse(storage.getItem(key));
  assert.equal(updated.content, 'Edited');
  assert.equal(recoveredState(remote, updated), 'stale');
  assert.equal(recoveredState(remote, { ...draft, updatedAt: 'newer' }), 'failed');
  assert.equal(recoveredState({}, {}), 'stale');
  assert.equal(recoveredState(remote, { ...remote, revision: '1700000000.000001000' }), 'stale');
  assert.equal(FirestoreSync.hasPending('reopen'), false);
});

test('a concurrent edit cancels the queued retry and keeps the newest local text', async t => {
  const storage = fakeStorage(t);
  storage.full = false;
  const version = { updatedAt: 'same-millisecond', revision: '1700000000.000001000' };
  const key = 'scribe:pending:concurrent';
  let finish;
  const fetch = t.mock.method(globalThis, 'fetch', (_, request) => {
    assert.equal(request.headers.get('if-match'), '"' + version.revision + '"');
    return new Promise(resolve => { finish = resolve; });
  });
  const states = [];
  const edit = content => stageDraft('concurrent', key, version,
    { title: 'A', content }, 'pending', value => states.push(value));
  edit('First draft');
  const writing = FirestoreSync.flush('concurrent');
  edit('Newest draft');
  finish(new Response(null, { status: 412 }));
  assert.equal(await writing, false);
  assert.equal(states.at(-1), 'stale');
  assert.equal(FirestoreSync.hasPending('concurrent'), false);
  assert.equal(JSON.parse(storage.getItem(key)).content, 'Newest draft');
  await FirestoreSync.flush('concurrent');
  assert.equal(fetch.mock.callCount(), 1);
});

test('the next queued save uses the full timestamp returned by the first write', async t => {
  const calls = [];
  const version = { revision: '1700000000.000001000' };
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    calls.push(request.headers.get('if-match'));
    return Response.json({ revision: '1700000000.00000' + (calls.length + 1) + '000', updatedAt: 'new' });
  });
  const write = FirestoreSync.updateScript('newer', { title: 'First' }, version);
  FirestoreSync.autoSave('newer', { title: 'Second' }, 1000, undefined, version);
  assert.equal(await write, true);
  assert.deepEqual(calls, ['"1700000000.000001000"', '"1700000000.000002000"']);
  assert.deepEqual(version, { updatedAt: 'new', revision: '1700000000.000003000' });
});
