const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { window } = new JSDOM('<main></main>', { url: 'https://scribe.test/doc' });
Object.assign(globalThis, { window, document: window.document, HTMLImageElement: window.HTMLImageElement,
  IS_REACT_ACT_ENVIRONMENT: true });
const { act, createElement, StrictMode } = require('react');
const { createRoot } = require('react-dom/client');
const { sectionsFromEditor, sectionsFromScript } = require('../.test-output/lib/script-document.js');
const Generator = require('../.test-output/components/ScriptImageGenerator.js').default;

function success() {
  return Response.json({ success: true, image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' });
}

function setup(t, respond) {
  const requests = [];
  const completed = [];
  const delays = [];
  const originalTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
    delay === 2000 ? delays.push(callback) : originalTimeout(callback, delay, ...args));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, signal: options.signal, ...JSON.parse(options.body) });
    return respond(requests.length);
  });
  const main = document.querySelector('main');
  const root = createRoot(main);
  t.after(() => act(() => root.unmount()));
  const render = scriptData => act(() => root.render(scriptData ? createElement(StrictMode, null,
    createElement(Generator, { scriptData, onImagesGenerated: value => completed.push(value) })) : null));
  const buttons = () => main.querySelectorAll('button');
  const click = (index = 0) => act(async () => buttons()[index].click());
  const advance = () => act(async () => delays.shift()());
  return { requests, completed, render, click, buttons, main, advance, delays };
}

test('document sections, missing images, remounts and repeated clicks never start extra requests', async t => {
  const page = setup(t, success);
  const script = sectionsFromScript({ 'Scene 3': 'Last.', 'Scene 1': '[A sunrise] First.', 'Scene 2': 'Middle.' });
  const data = { scriptId: 'draft', script };
  await page.render(data);
  assert.equal(page.requests.length, 0);
  assert.match(page.buttons()[1].textContent, /\(2\)/);
  await act(async () => {
    page.buttons()[1].click();
    page.buttons()[0].click();
  });
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].url, '/api/generate-image');
  assert.equal(page.requests[0].prompt, 'A sunrise');
  assert.equal(page.buttons()[0].disabled, true);
  await page.render({ ...data, title: 'Edited title' });
  await page.advance();
  assert.deepEqual(page.requests.map(item => item.prompt), ['A sunrise', 'Last']);
  const partial = page.completed[0];
  assert.equal(partial.imageGeneration.status, 'partial');
  assert.equal(partial.imageGeneration.completedImages, 2);
  assert.equal(page.main.querySelectorAll('figure').length, 2);
  assert.match(page.main.querySelector('figcaption').textContent, /Scene 1/);
  await page.render(null);
  await page.render(data);
  assert.equal(page.main.querySelectorAll('figure').length, 2);
  assert.equal(page.buttons()[1].disabled, true);
  await page.click();
  assert.equal(page.requests[2].prompt, 'Middle');
  assert.equal(page.buttons()[0].disabled, true);
  assert.equal(page.completed[1].imageGeneration.status, 'completed');
  assert.equal(page.completed[1].imageGeneration.completedImages, 3);
  assert.equal(partial.script[1].generatedImage, undefined);
  assert.equal(script[0].generatedImage, undefined);
});

test('failure stops the batch, labels the correct section and allows an explicit retry of missing images', async t => {
  const page = setup(t, count => count === 2 ? Response.json({ error: 'Service unavailable.' }, { status: 503 }) : success());
  await page.render({ script: sectionsFromEditor('<p>North.</p><p>South.</p><p>West.</p>') });
  await page.click();
  await page.advance();
  assert.equal(page.delays.length, 0);
  assert.equal(page.requests.length, 2);
  assert.equal(page.completed[0].imageGeneration.completedImages, 1);
  assert.match(page.main.querySelector('[role=alert]').textContent, /Section 2: Service unavailable/);
  await page.click();
  await page.advance();
  assert.deepEqual(page.requests.map(item => item.prompt), ['North', 'South', 'South', 'West']);
  assert.equal(page.main.querySelector('[role=alert]'), null);
  assert.equal(page.main.querySelector('[role=progressbar]').getAttribute('aria-valuenow'), '3');
});

test('a late response cannot write into another document or start work after leaving Images', async t => {
  let resolve;
  const page = setup(t, () => new Promise(done => { resolve = done; }));
  const data = { script: sectionsFromEditor('<p>Old</p><p>More</p>') };
  await page.render(data);
  await page.click();
  await page.render({ script: sectionsFromEditor('<p>New</p>') });
  assert.equal(page.requests[0].signal.aborted, true);
  await act(async () => resolve(success()));
  assert.equal(page.main.querySelector('figure'), null);
  await page.click();
  await page.render(null);
  assert.equal(page.requests[1].signal.aborted, true);
  await act(async () => resolve(success()));
  assert.equal(page.completed.length, 0);
  assert.equal(page.requests.length, 2);
  assert.equal(page.delays.length, 0);
});

test('leaving during the rate limit delay cancels pending requests and keeps completed images', async t => {
  const page = setup(t, success);
  const data = { script: sectionsFromEditor('<p>First</p><p>Second</p>') };
  await page.render(data);
  await page.click();
  await page.render(null);
  await page.advance();
  await page.render(data);
  assert.equal(page.requests.length, 1);
  assert.equal(page.main.querySelectorAll('figure').length, 1);
  assert.equal(page.buttons()[0].disabled, false);
});

test('empty documents, missing prompts and invalid responses never produce a blank preview', async t => {
  const page = setup(t, count => count === 1 ? new Response('Not JSON') : Response.json({ success: true }));
  await page.render({ script: sectionsFromEditor('<p><br></p>') });
  assert.match(page.main.textContent, /Add text/);
  assert.equal(page.buttons().length, 0);
  await page.render({ script: sectionsFromEditor('<p>[   ]</p><p>Real content</p>') });
  assert.equal(page.requests.length, 0);
  await page.click(1);
  await page.click();
  assert.deepEqual(page.requests.map(item => item.prompt), ['Real content', 'Real content']);
  assert.match(page.main.querySelector('[role=alert]').textContent, /Section 2: The image service/);
  assert.equal(page.main.querySelector('figure'), null);
});
