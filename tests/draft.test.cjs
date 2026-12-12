const test = require('node:test');
const assert = require('node:assert/strict');
const { FirestoreSync, stageDraft, hasConflict } = require('../.test-output/lib/firestore-sync.js');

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
  assert.deepEqual(JSON.parse(storage.getItem(key)), { updatedAt: 'original', title: 'Draft', content: 'ABC' });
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
