const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FirestoreSync, stageDraft, hasConflict, recoveredState,
  isOfflineDraft, pendingDraft, reconnectedState, versionedScript,
} = require('../.test-output/lib/firestore-sync.js');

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

test('a failed workspace read still allows local edits without PUT, even across storage failures', async t => {
  const storage = fakeStorage(t);
  const key = 'scribe:pending:offline';
  const original = { revision: '1700000000.000001000', title: 'Draft', content: 'Old' };
  storage.full = false;
  storage.setItem(key, JSON.stringify(original));
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const saved = versionedScript(await FirestoreSync.loadScript('offline'));
  assert.equal(saved, null);
  const draft = pendingDraft(JSON.parse(storage.getItem(key)));
  assert.equal(draft.title, original.title);
  assert.equal(draft.content, original.content);
  let state = 'offline';
  const edit = content => stageDraft('offline', key, draft, { title: 'New', content }, state, next => { state = next; });
  storage.full = true;
  edit('Changed');
  assert.equal(state, 'offline-unavailable');
  assert.equal(isOfflineDraft(state), true);
  storage.full = false;
  edit('Newest');
  assert.equal(state, 'offline');
  const copy = pendingDraft(JSON.parse(storage.getItem(key)));
  assert.equal(copy.content, 'Newest');
  assert.equal(copy.revision, original.revision);
  assert.equal(FirestoreSync.hasPending('offline'), false);
  await FirestoreSync.flush('offline');
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].method, undefined);
});

test('retry checks full revisions and cannot bypass a prior conflict or a storage warning', () => {
  const current = { revision: '1700000000.000002000', updatedAt: 'same-millisecond' };
  const draft = { ...current, title: '', content: '' };
  assert.equal(versionedScript(current), current);
  assert.equal(reconnectedState(current, draft, false), 'recovered');
  assert.equal(reconnectedState(current, draft, true), 'unavailable');
  for (const unsafe of [
    { ...draft, revision: '1700000000.000001000' },
    { ...draft, revision: undefined },
    { ...draft, conflict: true },
  ]) {
    assert.equal(reconnectedState(current, pendingDraft(unsafe), false), 'stale');
    assert.equal(reconnectedState(current, pendingDraft(unsafe), true), 'stale-unavailable');
  }
  for (const revision of [undefined, '', '0', '01.123456789', '253402300800.000000000', 123]) {
    assert.equal(versionedScript({ revision }), null);
  }
});

test('a malformed or incomplete recovery record is never promoted to a blank draft', () => {
  for (const value of [null, [], {}, { title: 'A' }, { content: '' }, { title: '', content: 3 }]) {
    assert.equal(pendingDraft(value), null);
  }
  const empty = pendingDraft({ title: '', content: '', fullData: { text: 'Old' } });
  assert.equal(empty.title, '');
  assert.equal(empty.content, '');
  assert.equal('fullData' in empty, false);
});

test('stalled or abandoned reads release the editor without accepting a late response', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise(resolve => {
    calls.push(signal);
    signal.addEventListener('abort', () => resolve(Response.json({ id: 'timeout', revision: '1.000000000' })));
  }));
  const controller = new AbortController();
  const expired = FirestoreSync.loadForEditing('timeout', controller.signal);
  t.mock.timers.tick(15000);
  assert.equal(await expired, null);
  assert.equal(controller.signal.aborted, false);
  const retry = FirestoreSync.loadForEditing('timeout', controller.signal);
  controller.abort();
  assert.equal(await retry, null);
  assert.equal(await FirestoreSync.loadForEditing('timeout', controller.signal), null);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(signal => signal.aborted));
});

test('a successful HTTP status without a valid write receipt cannot erase the backup', async t => {
  const storage = fakeStorage(t);
  storage.full = false;
  const key = 'scribe:pending:receipt';
  const version = { revision: '1700000000.000001000' };
  const draft = { title: 'Title', content: 'Keep this' };
  const replies = [
    new Response('<html>Unavailable</html>'),
    Response.json({ id: 'another', revision: '1700000000.000002000' }),
    Response.json({ id: 'receipt', revision: '1700000000.000003000' }),
  ];
  const headers = [];
  t.mock.method(globalThis, 'fetch', (_, options) => {
    headers.push(options.headers.get('if-match'));
    return replies.shift();
  });
  const states = [];
  stageDraft('receipt', key, version, draft, 'saved', state => states.push(state));
  for (let i = 0; i < 2; i++) {
    assert.equal(await FirestoreSync.flush('receipt'), false);
    assert.equal(states.at(-1), 'failed');
    assert.equal(JSON.parse(storage.getItem(key)).content, draft.content);
  }
  assert.equal(await FirestoreSync.flush('receipt'), true);
  assert.equal(states.at(-1), 'saved');
  assert.equal(storage.getItem(key), null);
  assert.deepEqual(headers, Array(3).fill('"1700000000.000001000"'));
  assert.equal(version.revision, '1700000000.000003000');
});

test('older, equal or rejected receipts never advance the edit base or erase the recovery record', async t => {
  const storage = fakeStorage(t);
  storage.full = false;
  const key = 'scribe:pending:monotonic';
  const version = { revision: '1700000000.000000009' };
  const draft = { title: 'Title', content: 'Keep this' };
  const replies = [
    { revision: '1699999999.999999999' },
    { revision: '1700000000.000000008' },
    { revision: '1700000000.000000009' },
    { revision: '1700000000.000000010', success: false },
    { revision: '1700000000.000000010' },
  ];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    assert.equal(init.headers.get('if-match'), '"1700000000.000000009"');
    return Response.json(replies.shift());
  });
  stageDraft('monotonic', key, version, draft, 'saved', () => {});
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal(await FirestoreSync.flush('monotonic'), false);
    assert.equal(version.revision, '1700000000.000000009');
    assert.equal(JSON.parse(storage.getItem(key)).content, draft.content);
  }
  assert.equal(await FirestoreSync.flush('monotonic'), true);
  assert.equal(storage.getItem(key), null);
  assert.equal(version.revision, '1700000000.000000010');
});

test('late saves cannot delete a reopened draft with a newer version or conflict flag', async t => {
  const storage = fakeStorage(t);
  storage.full = false;
  const key = 'scribe:pending:tab';
  const version = { revision: '9.999999999' };
  const draft = { title: 'A', content: 'B' };
  const reply = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', () => reply.promise);
  stageDraft('tab', key, version, draft, 'saved', () => {});
  const writing = FirestoreSync.flush('tab');
  const reopened = { ...draft, revision: '10.000000000', conflict: true };
  storage.setItem(key, JSON.stringify(reopened));
  reply.resolve(Response.json({ revision: '10.000000000' }));
  assert.equal(await writing, true);
  assert.deepEqual(JSON.parse(storage.getItem(key)), reopened);
});

test('stalled writes release the editor and late acknowledgements cannot clear the draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = fakeStorage(t);
  storage.full = false;
  const key = 'scribe:pending:timeout';
  const version = { revision: '1.000000000' };
  const draft = { title: 'A', content: 'Latest' };
  const request = t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve(Response.json({ success: true, id: 'timeout', revision: '2.000000000' })));
  }));
  stageDraft('timeout', key, version, draft, 'saved', () => {});
  const writing = FirestoreSync.flush('timeout');
  const creating = FirestoreSync.saveScript(draft);
  t.mock.timers.tick(30000);
  assert.equal(await writing, false);
  assert.equal(await creating, null);
  assert.equal(version.revision, '1.000000000');
  assert.equal(JSON.parse(storage.getItem(key)).content, draft.content);
  request.mock.mockImplementation(async () => Response.json({ id: 'timeout', success: false }));
  assert.equal(await FirestoreSync.saveScript(draft), null);
  request.mock.mockImplementation(async () => Response.json({ id: 'timeout', success: true, revision: '2.000000000' }));
  assert.equal(await FirestoreSync.saveScript(draft), 'timeout');
  assert.equal(await FirestoreSync.flush('timeout'), true);
  assert.equal(storage.getItem(key), null);
});

test('queued saves persist their actual precondition before sending and cannot silently retry on failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = fakeStorage(t);
  storage.full = false;
  const key = 'scribe:pending:queued';
  const version = { revision: '1.000000000' };
  const writes = [];
  t.mock.method(globalThis, 'fetch', (_, request) => {
    const job = Promise.withResolvers();
    writes.push({ ...job, match: request.headers.get('if-match') });
    return job.promise;
  });
  const edit = content => stageDraft('queued', key, version,
    { title: 'Title', content }, 'pending', () => {});
  edit('First');
  const writing = FirestoreSync.flush('queued');
  edit('Latest');
  writes[0].resolve(Response.json({ revision: '1.000000001' }));
  await new Promise(resolve => setImmediate(resolve));
  const pending = JSON.parse(storage.getItem(key));
  assert.equal(pending.content, 'Latest');
  assert.equal(pending.revision, '1.000000001');
  assert.equal(writes[1].match, JSON.stringify(pending.revision));
  writes[1].resolve(new Response(null, { status: 503 }));
  assert.equal(await writing, false);
  t.mock.timers.tick(2500);
  assert.equal(writes.length, 2);
  assert.equal(recoveredState(version, pending), 'failed');
  const retry = FirestoreSync.flush('queued');
  writes[2].resolve(Response.json({ revision: '1.000000002' }));
  assert.equal(await retry, true);
  assert.equal(storage.getItem(key), null);
});
