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

const { readDocumentCopy, documentCopy, creationPayload } = require('../.test-output/lib/script-copy.js');
const { readJson, fields } = require('../.test-output/lib/project-api.js');
const copyFile = data => new Blob([JSON.stringify(data)], { type: 'application/json' });

test('downloaded copies reopen as independent tab drafts with outline, timing and active edits', async t => {
  const calls = t.mock.method(globalThis, 'fetch', assert.fail);
  const original = openDocument({
    title: 'Résumé 🖋️',
    content: '<h2>0:00–0:25 — Hook</h2><p>Edited <strong>text</strong></p>',
    targetDuration: 95,
    storyline: { sections: [{ nom: 'Hook', duree_sec: 25, objectifs: ['Explain'] }] },
    script: [{ content: 'Stale content' }],
  });
  const downloaded = documentCopy(original);
  const restored = await readDocumentCopy(copyFile({
    ...downloaded, scriptId: 'live_1', id: 'existing', revision: '1.000000000',
    fullData: { privateNote: 'Do not copy' },
  }));
  assert.deepEqual(restored, downloaded);
  const url = projectUrl(restored);
  assert.match(url, /^\/doc\?draft=[0-9a-f-]+$/);
  const saved = JSON.parse(sessionStorage.getItem('scribe:draft:' + url.split('=')[1]));
  const reopened = openDocument(saved);
  assert.deepEqual(reopened, original);
  assert.deepEqual(reopened.sections, [{ timestamp: '0:00–0:25', section: 'Hook', content: 'Edited text' }]);
  assert.equal(calls.mock.callCount(), 0);
});

test('legacy exports and deliberately cleared fields override generated content on reopen', async () => {
  const old = { Title: 'Generated', Script: [{ content: 'Old paragraph' }] };
  const generated = await readDocumentCopy(copyFile(old));
  assert.equal(generated.title, 'Generated');
  assert.match(generated.content, /Old paragraph/);
  const empty = { title: '', content: '' };
  const reopened = openDocument({ fullData: { ...old, ...empty } });
  assert.equal(reopened.title, '');
  assert.deepEqual(reopened.sections, []);
  assert.deepEqual(documentCopy(reopened, true), empty);
  assert.deepEqual(await readDocumentCopy(copyFile({ ...empty, ...old })), empty);
});

test('copies are sanitized and external image loading is opt-in', async () => {
  const file = copyFile({
    title: 'Image', content: '<p onclick="bad()">Hello <b>safe</b><script>bad()</script>' +
      '<img src="https://images.test/example.png" alt="Photo &amp; text" onerror="bad()"></p>',
  });
  const local = await readDocumentCopy(file);
  assert.equal(local.content, '<p>Hello <b>safe</b>Photo &amp; text</p>');
  const linked = await readDocumentCopy(file, true);
  assert.match(linked.content, /<img src="https:\/\/images.test\/example.png"/);
  assert.match(linked.content, /no-referrer/);
  assert.doesNotMatch(linked.content, /bad/);
});

test('invalid or oversized copies do not create a workspace link or a tab draft', async () => {
  const count = sessionStorage.length;
  for (const file of [
    new Blob(['{private']), new Blob([new Uint8Array([255])]), copyFile({ title: 'missing body' }),
    copyFile({ content: 'missing title' }), copyFile({ scriptId: 'live' }), copyFile({ script: [] }),
    copyFile({ title: 'X', content: '<script>private</script>' }),
    copyFile({ title: 'X', content: 'Body', targetDuration: -1 }),
  ]) await assert.rejects(readDocumentCopy(file), /valid Scribe/);
  await assert.rejects(readDocumentCopy({ size: 8388609, arrayBuffer: assert.fail }), /8 MiB/);
  assert.equal(sessionStorage.length, count);
});

test('large scripts fit the real request limit by dropping only the duplicate section cache', async () => {
  const title = 'Long copy';
  const content = 'é'.repeat(225000);
  const source = openDocument({ title, content: '<p>Short paragraph</p>' });
  assert.deepEqual(creationPayload(source).script, source.sections);
  const record = { ...source, content: '<p>' + content + '</p>', sections: [{ ...source.sections[0], content }] };
  const full = { ...documentCopy(record), script: record.sections };
  const post = data => new Request('https://scribe.test/api/scripts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  await assert.rejects(readJson(post(full)), { status: 413 });
  const accepted = fields.parse(await readJson(post(creationPayload(record))));
  assert.deepEqual(accepted, documentCopy(record));
  assert.equal(accepted.content, record.content);
});
