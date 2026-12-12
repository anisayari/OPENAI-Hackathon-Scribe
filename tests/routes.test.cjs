const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../.test-output/lib/firebase-admin.js');
const { apiLogger } = require('../.test-output/lib/logger.js');
const scripts = require('../.test-output/app/api/scripts/route.js');
const record = require('../.test-output/app/api/scripts/[id]/route.js');
const { POST: sync } = require('../.test-output/app/api/scripts/sync/route.js');
const { POST: train } = require('../.test-output/app/api/fine-tuning/create/route.js');
const { POST: upload } = require('../.test-output/app/api/parse-file/route.js');

const url = 'https://scribe.test/api/scripts';
const body = value => new Request(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
});
const context = id => ({ params: Promise.resolve({ id }) });

test('malformed, empty, oversized requests and invalid IDs stop before database access', async t => {
  const calls = t.mock.method(db, 'database', () => { throw new Error('Offline'); });
  assert.equal((await scripts.POST(body({ id: 'forged' }))).status, 400);
  assert.equal((await scripts.POST(body({ targetDuration: -1 }))).status, 400);
  assert.equal((await scripts.POST(body({ content: 'a'.repeat(850000) }))).status, 413);
  assert.equal((await scripts.POST(new Request(url, { method: 'POST', body: 'invalid' }))).status, 415);
  assert.equal((await record.GET(new Request(url), context('a/b'))).status, 400);
  for (const query of ['limit=0', 'limit=51', 'offset=-1', 'limit=1bad', 'offset=501']) {
    assert.equal((await scripts.GET(new Request(url + '?' + query))).status, 400);
  }
  assert.equal(calls.mock.callCount(), 0);
});

test('server assigns identifiers and accepts only editable fields', async t => {
  const insert = t.mock.method(db, 'insertScript', async () => ({ id: 'generated' }));
  const response = await scripts.POST(body({ id: 'fake', title: 'New', admin: true, updatedAt: 'fake' }));
  assert.equal(response.status, 201);
  assert.deepEqual(insert.mock.calls[0].arguments[0], { title: 'New' });
  assert.deepEqual(await response.json(), { success: true, id: 'generated', script: { id: 'generated', title: 'New' } });
});

test('legacy documents without updatedAt appear in order without prompt, body or duplicate IDs', async t => {
  const old = { id: 'original', data: () => ({ id: 'fake', Title: 'Old', createdAt: '2021-01-01', prompt: 'private' }) };
  const recent = { id: 'current', data: () => ({ title: 'Current', updatedAt: { toDate: () => new Date('2024-01-01') }, content: 'private' }) };
  const index = { orderBy: field => ({ limit: () => ({ get: async () => ({ docs: field === 'createdAt' ? [old, recent] : [recent] }) }) }) };
  t.mock.method(db, 'database', () => ({ collection: () => ({ select: () => index }) }));
  const response = await scripts.GET(new Request(url));
  const result = await response.json();
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(result.scripts.map(script => script.id), ['current', 'original']);
  assert.equal(result.scripts[1].title, 'Old');
  assert.doesNotMatch(JSON.stringify(result), /private|fake/);
});

test('deleted scripts cannot be recreated by delayed saves', async t => {
  let patch;
  const target = { update: async fields => { patch = fields; throw { code: 5 }; } };
  t.mock.method(db, 'database', () => ({ collection: () => ({ doc: () => target }) }));
  const response = await record.PUT(body({ title: 'Edited', createdAt: 'wrong', id: 'other' }), context('id'));
  assert.equal(response.status, 404);
  assert.deepEqual(Object.keys(patch).sort(), ['title', 'updatedAt']);
});

test('session sync reads parsed JSON and batch validation occurs before any write', async t => {
  let session, operations = [], commits = 0;
  const batch = { update: (ref, fields) => operations.push([ref.id, fields.title]), commit: async () => commits++ };
  const database = t.mock.method(db, 'database', () => ({
    batch: () => batch,
    collection: collection => ({ doc: id => ({ id, set: async fields => { session = { collection, id, fields }; } }) }),
  }));
  for (const scripts of [[], [{ id: 'x' }], [{ id: 'x', title: 'A' }, { id: 'x', title: 'B' }]]) {
    assert.equal((await sync(body({ operation: 'batch_update', scripts }))).status, 400);
  }
  assert.equal(database.mock.callCount(), 0);
  assert.equal((await sync(body({ operation: 'sync_session', sessionId: 's1', progress: 10, agentData: { ready: true } }))).status, 200);
  assert.equal(session.collection, 'sessions');
  assert.equal(session.id, 's1');
  assert.equal(session.fields.progress, 10);
  assert.deepEqual(session.fields.agentData, { ready: true });
  const result = await sync(body({ operation: 'batch_update', scripts: [{ id: 'aa', title: 'A' }, { id: 'bb', title: 'B' }] }));
  assert.equal(result.status, 200);
  assert.equal(commits, 1);
  assert.deepEqual(operations, [['aa', 'A'], ['bb', 'B']]);
});

test('sensitive request fields never enter opt-in diagnostics', t => {
  const setting = process.env.SCRIBE_LOG_STATUS;
  t.after(() => {
    if (setting === undefined) delete process.env.SCRIBE_LOG_STATUS;
    else process.env.SCRIBE_LOG_STATUS = setting;
  });
  const output = t.mock.method(console, 'info', () => {});
  process.env.SCRIBE_LOG_STATUS = '1';
  apiLogger.log('private', 'private', { content: 'private' }, new Error('private'));
  assert.doesNotMatch(JSON.stringify(output.mock.calls[0].arguments), /private/);
});

test('invalid training submissions never reach a billable endpoint', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  const sample = { messages: ['system', 'user', 'assistant'].map(role => ({ role, content: 'demo' })) };
  for (const training_data of [[sample], Array(10).fill(sample), []]) {
    assert.equal((await train(body({ training_data }))).status, 400);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('text import preserves dates, paragraphs and UTF-8 accents', async () => {
  const text = 'Un exemple pour vérifier le contenu et la date du 5 mai 2024.\n\nUne seconde phrase avec des caractères accentués.';
  const data = new FormData();
  data.set('file', new File([text], 'script.TXT'));
  const request = new Request(url, { method: 'POST', body: data });
  request.headers.set('content-length', (await request.clone().arrayBuffer()).byteLength);
  const response = await upload(request);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).content, text);
});

test('conditional saves pass a Firestore precondition and keep sub-millisecond precision', async t => {
  const { Timestamp } = require('firebase-admin/firestore');
  let stamp = new Timestamp(1700000000, 1000);
  let title = 'One', writes = 0;
  const ref = {
    get: async () => ({ updateTime: stamp, data: () => ({ title, revision: 'forged', updatedAt: stamp }) }),
    update: async (data, condition) => {
      if (!stamp.isEqual(condition.lastUpdateTime)) throw { code: 9 };
      title = data.title;
      writes++;
      stamp = new Timestamp(1700000000, 2000);
      return { writeTime: stamp };
    },
  };
  t.mock.method(db, 'database', () => ({ collection: () => ({ doc: () => ref }) }));
  const read = await (await record.GET(new Request(url), context('script'))).json();
  assert.equal(read.revision, '1700000000.000001000');
  const save = (tag, title) => {
    const req = body({ title });
    req.headers.set('If-Match', tag);
    return record.PUT(req, context('script'));
  };
  for (const tag of ['*', '', 'not-quoted', '"1.1"', '"999999999999.000002000"']) {
    assert.equal((await save(tag, 'Invalid')).status, 400);
  }
  const first = await save('"' + read.revision + '"', 'Two');
  assert.equal(first.status, 200);
  const updated = await first.json();
  assert.equal(updated.updatedAt, read.updatedAt);
  assert.equal(updated.revision, '1700000000.000002000');
  assert.equal((await save('"' + read.revision + '"', 'Three')).status, 412);
  assert.equal(writes, 1);
  assert.equal(title, 'Two');
});
