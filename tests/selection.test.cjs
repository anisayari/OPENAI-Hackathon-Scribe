const test = require('node:test');
const assert = require('node:assert/strict');
const client = require('../.test-output/lib/advanced-agents/openai-client.js');
const { POST } = require('../.test-output/app/api/ai/selection-action/route.js');

const passage = 'L’été revient bientôt.';
const request = (text = passage, action = 'rewrite') => new Request('https://scribe.test/api/ai/selection-action', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text, action }),
});

function configure(t) {
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test';
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  });
}

test('the editor only sends supported actions and nonempty, bounded passages to the provider', async t => {
  configure(t);
  const api = t.mock.method(client, 'provider', () => { throw new Error('Unexpected request'); });
  for (const data of [[' '], [passage, 'run'], [null], ['a'.repeat(16001)]]) {
    assert.equal((await POST(request(...data))).status, 400);
  }
  assert.equal((await POST(request('a'.repeat(100000)))).status, 413);
  delete process.env.OPENAI_API_KEY;
  assert.equal((await POST(request())).status, 503);
  assert.equal(api.mock.callCount(), 0);
});

test('selection actions pass only the selected text and cancellation signal, with no automatic retries', async t => {
  configure(t);
  const create = t.mock.fn(async () => ({
    choices: [{ finish_reason: 'stop', message: { content: '  A shorter passage.  ' } }],
  }));
  t.mock.method(client, 'provider', () => ({ chat: { completions: { create } } }));
  for (const action of ['expand', 'rewrite', 'translate', 'explain', 'summarize']) {
    const input = request(passage, action);
    const response = await POST(input);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await response.json(), { newText: 'A shorter passage.' });
    const [payload, options] = create.mock.calls.at(-1).arguments;
    assert.deepEqual(payload.messages.slice(1), [{ role: 'user', content: passage }]);
    assert.equal(options.signal, input.signal);
    assert.equal(options.maxRetries, 0);
  }
  assert.equal(create.mock.callCount(), 5);
});

test('truncated, empty and failed responses do not replace the original selection or leak diagnostics', async t => {
  configure(t);
  for (const result of [{ finish_reason: 'length', message: { content: 'partial' } }, { message: {} }, null]) {
    const create = async () => {
      if (!result) throw new Error('private');
      return { choices: [result] };
    };
    const api = t.mock.method(client, 'provider', () => ({ chat: { completions: { create } } }));
    const response = await POST(request());
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /private|partial|newText/);
    api.mock.restore();
  }
});
