import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitForBackend } from './backend-wake.js';

test('Render wake ignores loading HTML and 503, then accepts only healthy JSON', async () => {
  const responses = [
    new Response('<html>Starting</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    new Response('unavailable', { status: 503 }),
    Response.json({ success: true, data: { status: 'ok' } }),
  ];
  let attempts = 0;
  await waitForBackend('https://bot.example', {
    fetcher: async (input, init) => {
      assert.equal(input, 'https://bot.example/api/healthz');
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.method, 'GET');
      assert.equal(init?.headers, undefined);
      return responses[attempts++]!;
    },
    pause: async () => {},
  });
  assert.equal(attempts, 3);
});
test('Wake failure does not clear or request owner authorization', async () => {
  await assert.rejects(waitForBackend('https://bot.example', {
    timeoutMs: 15, fetcher: async () => new Response('unavailable', { status: 503 }),
  }), /autorização foi preservada/);
});
test('Wake cancellation aborts attempts', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(waitForBackend('https://bot.example', { signal: controller.signal }), { name: 'AbortError' });
});
