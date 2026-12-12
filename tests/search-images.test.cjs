const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../.test-output/lib/firebase-admin.js');
const client = require('../.test-output/lib/advanced-agents/openai-client.js');
const { POST } = require('../.test-output/app/api/ai/search-images/route.js');

const mixed = { query: 'snow', count: 5, budget: 'mixed', generateIfNeeded: true };
const request = (body, signal) => new Request('https://scribe.test/api/ai/search-images', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
});

function fixtures(t, fetchResponse) {
  for (const key of ['PEXELS_API_KEY', 'DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD']) {
    const original = process.env[key];
    process.env[key] = 'fixture';
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }

  const calls = [];
  const saved = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    const host = new URL(url).hostname;
    calls.push({ host, signal });
    return fetchResponse(host);
  });
  t.mock.method(client, 'provider', () => ({
    images: {
      generate: async (_payload, { signal }) => {
        calls.push({ host: 'generation', signal });
        return { data: [{ url: 'https://images.test/generated' }] };
      },
    },
  }));
  t.mock.method(db, 'database', () => ({
    collection: () => ({
      doc: id => ({ collection: () => ({ add: value => saved.push({ id, value }) }) }),
    }),
  }));
  return { calls, saved };
}

test('free and default searches never fall back to paid providers', async t => {
  const { calls } = fixtures(t, () => Response.json({ photos: [] }));
  for (const body of [{ query: 'snow' }, { ...mixed, budget: 'free' }]) {
    const req = request(body);
    const response = await POST(req);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).images, []);
    assert.equal(calls.at(-1).signal, req.signal);
  }
  assert.deepEqual(calls.map(call => call.host), ['api.pexels.com', 'api.pexels.com']);
});

test('missing credentials and provider failures are distinct from an empty result', async t => {
  const { calls, saved } = fixtures(t, () => { throw new Error('offline'); });
  const body = { query: 'snow', sessionId: 'demo' };
  assert.equal((await POST(request(body))).status, 503);
  delete process.env.PEXELS_API_KEY;
  assert.equal((await POST(request(body))).status, 503);
  assert.equal((await POST(request({ ...mixed, query: '  ' }))).status, 400);
  assert.equal(calls.length, 1);
  assert.equal(saved.length, 0);
});

test('explicit mixed searches can recover from a Pexels outage and save to the given session', async t => {
  const { calls, saved } = fixtures(t, host => host === 'api.pexels.com'
    ? new Response(null, { status: 503 })
    : Response.json({ tasks: [] }));
  const req = request({ ...mixed, sessionId: 'demo' });
  const response = await POST(req);
  assert.equal(response.status, 200);
  assert.deepEqual(calls.map(call => call.host), ['api.pexels.com', 'api.dataforseo.com', 'generation']);
  for (const call of calls) assert.equal(call.signal, req.signal);
  assert.equal((await response.json()).images[0].url, 'https://images.test/generated');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, 'demo');
  assert.equal(saved[0].value.resultsCount, 1);
});

for (const stage of ['api.pexels.com', 'api.dataforseo.com']) {
  test(`cancellation during ${stage} stops subsequent services and history writes`, async t => {
    const controller = new AbortController();
    const { calls, saved } = fixtures(t, host => {
      if (host === stage) {
        controller.abort();
        throw controller.signal.reason;
      }
      return Response.json({ photos: [] });
    });
    const response = await POST(request({ ...mixed, sessionId: 'demo' }, controller.signal));
    assert.equal(response.status, 499);
    assert.equal(calls.at(-1).host, stage);
    assert.equal(calls.at(-1).signal.aborted, true);
    assert.equal(saved.length, 0);
  });
}
