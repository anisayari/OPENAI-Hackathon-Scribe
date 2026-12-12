const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { window } = new JSDOM('', { url: 'https://scribe.test' });
for (const name of ['sessionStorage', 'document', 'HTMLImageElement']) globalThis[name] = window[name];
const { readProject, projectUrl } = require('../.test-output/lib/project-stream.js');
const { progressStream, sendAgentEvent } = require('../.test-output/lib/agent-events.js');
const { openDocument, sectionsFromEditor } = require('../.test-output/lib/script-document.js');
const { authorize } = require('../.test-output/lib/workspace.js');
const { FirestoreSync: sync } = require('../.test-output/lib/firestore-sync.js');

test('UTF-8, comments, multiple data lines and EOF work even at single byte boundaries', async () => {
  const input = ': ping\r\n\r\ndata: {"type":"youtube",\r\ndata: "title":"été"}\r\n\r\n' +
    'data: {"type":"final","content":{"title":"🎬 Café"}}';
  const events = [];
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(input)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }));
  assert.deepEqual(await readProject(response, event => events.push(event)), { title: '🎬 Café' });
  assert.deepEqual(events, [{ type: 'youtube', title: 'été' }]);
});

test('missing final event, broken payload or upstream error cannot produce a document', async () => {
  for (const message of [': ping\n\n', 'data: {', 'data: {"type":"error"}', 'data: {"type":"final"}']) {
    await assert.rejects(readProject(new Response(message), () => {}));
  }
});

test('the first final event cancels the rest of the response', async () => {
  let cancelled = false;
  const source = new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('data: {"type":"final","content":{"title":"Done"}}\n\n')); },
    cancel() { cancelled = true; },
  });
  assert.deepEqual(await readProject(new Response(source), () => {}), { title: 'Done' });
  assert.equal(cancelled, true);
});

test('disconnecting an older progress subscriber does not unregister its replacement', async () => {
  const controller = new AbortController();
  const old = progressStream('s', controller.signal).getReader();
  const current = progressStream('s', controller.signal).getReader();
  await old.cancel();
  await current.read();
  sendAgentEvent('s', 'progress', { percentage: 80 });
  assert.match(new TextDecoder().decode((await current.read()).value), /"percentage":80/);
  controller.abort();
  assert.equal((await current.read()).done, true);
});

test('project links contain only a canonical ID or an opaque tab-local draft key', () => {
  const project = { title: 'Private title', content: 'Private body' };
  const draft = projectUrl(project);
  assert.match(draft, /^\/doc\?draft=[0-9a-f-]+$/);
  assert.deepEqual(JSON.parse(sessionStorage.getItem('scribe:draft:' + draft.split('=')[1])), project);
  assert.equal(projectUrl({ ...project, scriptId: 'live_1' }), '/doc?id=live_1');
  assert.doesNotMatch(projectUrl({ ...project, scriptId: '../private' }), /private/i);
});

test('saved edits including intentional clearing override generated originals', () => {
  const doc = { title: 'Example', script: [{ timestamp: '00:01', content: 'Original' }] };
  assert.match(openDocument(doc).content, /Original/);
  assert.equal(openDocument({ ...doc, content: '' }).content, '');
  assert.equal(openDocument({ ...doc, content: '<p>Edited</p>' }).content, '<p>Edited</p>');
  const nested = openDocument({ fullData: { Title: 'Old', Script: { 'Scene 10': 'Ten', 'Scene 2': 'Two' } } });
  assert.equal(nested.title, 'Old');
  assert.deepEqual(nested.sections.map(s => s.content), ['Two', 'Ten']);
  assert.deepEqual(sectionsFromEditor('<p>One</p><p>Two &amp; Three</p>').map(s => s.content), ['One', 'Two & Three']);
});

test('active markup is excluded, formatting survives and generated data is plain text', () => {
  const saved = openDocument({ content: '<p onclick="bad()">Hello <b>safe</b><svg><script>bad</script></svg>' +
    '<iframe src="about:blank"></iframe><img src="javascript:bad()"></p>' });
  assert.equal(saved.content, '<p>Hello <b>safe</b></p>');
  const generated = openDocument({ Script: [{ content: '<img src=x>' }] });
  assert.match(generated.content, /&lt;img src=x&gt;/);
  const image = openDocument({ content: '<img onerror=bad src="https://images.test/example.png">' });
  assert.doesNotMatch(image.content, /onerror/);
  assert.match(image.content, /no-referrer/);
});

test('production requires HTTPS configuration, credentials and a canonical origin for writes', () => {
  const config = { development: false, origin: 'https://scribe.test', password: 'a'.repeat(48) };
  const auth = 'Basic ' + btoa('scribe:' + config.password);
  const post = (origin, authorization = auth, host = 'scribe.test') =>
    new Request('https://scribe.test/api/scripts', { method: 'POST', headers: { origin, authorization, host } });
  assert.equal(authorize(post(config.origin), config), null);
  assert.equal(authorize(post(config.origin), { development: false }).status, 503);
  assert.equal(authorize(post(config.origin, 'Basic incorrect'), config).status, 401);
  assert.equal(authorize(post('https://other.test'), config).status, 403);
  assert.equal(authorize(post(config.origin, auth, 'other.test'), config).status, 403);
  assert.equal(authorize(new Request('http://localhost:3000'), { development: true }), null);
});

test('edits coalesce by script and serialize while another write is in flight', async t => {
  const calls = [];
  const pending = [];
  t.mock.method(globalThis, 'fetch', (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return new Promise(resolve => pending.push(resolve));
  });
  sync.autoSave('first', { title: 'Title' });
  sync.autoSave('first', { content: 'A' });
  sync.autoSave('second', { content: 'B' });
  const a = sync.flush('first');
  const b = sync.flush('second');
  sync.autoSave('first', { content: 'C' });
  assert.deepEqual(calls, [
    ['/api/scripts/first', { title: 'Title', content: 'A' }],
    ['/api/scripts/second', { content: 'B' }],
  ]);
  pending[1](Response.json({})); await b;
  pending[0](Response.json({}));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls[2], ['/api/scripts/first', { content: 'C' }]);
  pending[2](Response.json({}));
  assert.equal(await a, true);
  assert.equal(sync.hasPending('first'), false);
});

test('a failed write is retried with the newest text and retained title', async t => {
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    writes.push(JSON.parse(init.body));
    return new Response(null, { status: writes.length === 1 ? 503 : 200 });
  });
  assert.equal(await sync.updateScript('retry', { content: 'old', title: 'Title' }), false);
  assert.equal(sync.hasPending('retry'), true);
  assert.equal(await sync.updateScript('retry', { content: 'new' }), true);
  assert.deepEqual(writes.at(-1), { title: 'Title', content: 'new' });
});

test('deleting suppresses queued edits and invalid IDs cannot reach a URL', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  sync.autoSave('remove', { title: 'Queued' });
  assert.equal(await sync.deleteScript('remove'), true);
  await sync.flush('remove');
  assert.equal(await sync.loadScript('../invalid'), null);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].method, 'DELETE');
});
