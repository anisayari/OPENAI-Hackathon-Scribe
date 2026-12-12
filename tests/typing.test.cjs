const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { act, createElement, StrictMode } = require('react');
const client = require('../.test-output/lib/advanced-agents/openai-client.js');
const { POST } = require('../.test-output/app/api/ai/analyze-typing/route.js');
const Assistant = require('../.test-output/components/TypingAssistant.js').default;

function request(text, signal) {
  return new Request('https://scribe.test/api/ai/analyze-typing', {
    method: 'POST', signal, body: JSON.stringify({ text }),
  });
}

test('invalid and aborted contexts skip the provider, an empty result is a successful analysis', async t => {
  const create = t.mock.fn(async () => ({ choices: [{ message: { content: '{"suggestions":[]}' } }] }));
  t.mock.method(client, 'provider', () => ({ chat: { completions: { create } } }));
  for (const text of ['short', 'x'.repeat(201), null]) await POST(request(text));
  await POST(request('A cancelled context', AbortSignal.abort()));
  assert.equal(create.mock.callCount(), 0);
  const input = request('A valid paragraph');
  const response = await POST(input);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { suggestions: [] });
  assert.equal(create.mock.calls[0].arguments[1].signal, input.signal);
});

test('a provider failure and malformed replies are distinguishable from a valid empty result', async t => {
  for (const content of [undefined, null, '{invalid', '{"suggestions":{}}']) {
    const mock = t.mock.method(client, 'provider', () => {
      if (content === undefined) throw new Error('Private error');
      return { chat: { completions: { create: async () => ({ choices: [{ message: { content } }] }) } } };
    });
    const output = await POST(request('Private paragraph'));
    assert.equal(output.status, 503);
    assert.doesNotMatch(await output.text(), /Private/);
    mock.mock.restore();
  }
});

function setup(t, respond) {
  const dom = new JSDOM('<main></main>');
  const previous = { window: globalThis.window, document: globalThis.document,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const main = document.querySelector('main');
  const root = require('react-dom/client').createRoot(main);
  const applied = [];
  const timers = new Set();
  const schedule = globalThis.setTimeout;
  const cancel = globalThis.clearTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms !== 1000) return schedule(callback, ms, ...args);
    timers.add(callback);
    return callback;
  });
  t.mock.method(globalThis, 'clearTimeout', id => {
    if (!timers.delete(id)) cancel(id);
  });
  const fetch = t.mock.method(globalThis, 'fetch', respond);
  t.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    Object.assign(globalThis, previous);
  });
  const render = content => act(() => root.render(createElement(StrictMode, null,
    createElement(Assistant, { content, onSuggestion: choice => applied.push(choice) }))));
  const buttons = () => main.querySelectorAll('button');
  const click = (index = 0) => act(() => buttons()[index].click());
  const run = () => act(async () => {
    assert.equal(timers.size, 1);
    const [callback] = timers;
    timers.clear();
    callback();
  });
  return { main, render, click, buttons, fetch, run, applied, timers };
}

test('writing assistance requires activation, counts whitespace correctly and respects the selected text', async t => {
  const choice = '  Use this wording. ';
  const page = setup(t, async () => Response.json({ suggestions: [
    null, { type: 'idea', text: [] }, { type: 'grammar', text: 'First' }, { type: 'style', text: choice },
  ] }));
  await page.render('This paragraph must not be sent until enabled.');
  assert.equal(page.timers.size, 0);
  await page.click();
  assert.equal(document.activeElement, page.buttons()[0]);
  await page.render('  \tSingle\n');
  assert.match(page.main.textContent, /Monitoring 1 word\b/);
  assert.equal(page.timers.size, 0);
  await page.render('a'.repeat(250) + '  word\n\tthird   ');
  assert.match(page.main.textContent, /Monitoring 3 words/);
  await page.run();
  assert.equal(page.fetch.mock.callCount(), 1);
  assert.equal(JSON.parse(page.fetch.mock.calls[0].arguments[1].body).text.length, 200);
  assert.equal(page.buttons().length, 3);
  assert.equal(page.buttons()[2].type, 'button');
  assert.deepEqual(page.applied, []);
  await page.click(2);
  assert.deepEqual(page.applied, [choice]);
  await act(() => page.buttons()[2].dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })));
  assert.equal(page.buttons().length, 1);
  assert.equal(document.activeElement, page.buttons()[0]);
});

test('stale requests cannot show an error or suggestion after a context change or dismissal', async t => {
  const pending = [];
  const page = setup(t, async () => new Promise(resolve => pending.push(resolve)));
  await page.render('A paragraph which is long enough');
  await page.click();
  await page.run();
  await page.render('The paragraph has now changed');
  assert.equal(page.fetch.mock.calls[0].arguments[1].signal.aborted, true);
  await act(async () => pending.shift()(Response.json({ suggestions: [{ type: 'idea', text: 'Old suggestion' }] })));
  assert.doesNotMatch(page.main.textContent, /Old suggestion/);
  await page.run();
  await page.click();
  assert.equal(page.fetch.mock.calls[1].arguments[1].signal.aborted, true);
  await act(async () => pending.shift()(new Response('', { status: 503 })));
  await page.click();
  assert.equal(page.main.querySelector('[role=alert]'), null);
  await page.click();
  assert.equal(page.timers.size, 0);
});

test('HTTP errors and malformed suggestions offer an explicit retry without applying edits', async t => {
  const replies = [new Response('', { status: 503 }), Response.json({ suggestions: [null, { type: 'idea', text: {} }] }),
    Response.json({ suggestions: [] })];
  const page = setup(t, async () => replies.shift());
  await page.render('An intentionally long enough paragraph');
  await page.click();
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.run();
    assert.match(page.main.querySelector('[role=alert]').textContent, /Retry/);
    assert.equal(page.timers.size, 0);
    await page.click(1);
    assert.equal(document.activeElement, page.buttons()[0]);
  }
  await page.run();
  assert.equal(page.main.querySelector('[role=alert]'), null);
  assert.match(page.main.textContent, /No suggestions/);
  assert.deepEqual(page.applied, []);
});
