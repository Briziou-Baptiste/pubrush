const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');

const worker = readFileSync(resolve(__dirname, '../public/sw.js'), 'utf8');

test('PWA worker intercepts only same-origin GET navigations and stores no response', async () => {
  const listeners = {};
  const requests = [];
  const network = new Response('online');
  let online = true;
  vm.runInNewContext(worker, {
    URL, Response,
    self: { location: { origin: 'https://pubrush.test' }, addEventListener: (type, handler) => { listeners[type] = handler; } },
    fetch: async (request, options) => {
      requests.push(options.cache);
      if (!online) throw new Error('offline');
      return network;
    },
  });
  function dispatch(path, method = 'GET', mode = 'navigate') {
    let answer;
    listeners.fetch({ request: { url: new URL(path, 'https://pubrush.test').href, method, mode }, respondWith: value => { answer = value; } });
    return answer;
  }
  for (const [path, method, mode] of [
    ['/api/auth/session'], ['/api/barathons/1/expenses'], ['/api/ws/1'],
    ['/join/secret', 'POST'], ['/app', 'GET', 'cors'], ['https://tiles.test/map'],
  ]) assert.equal(dispatch(path, method, mode), undefined);
  assert.equal(await dispatch('/app/history/1'), network);
  online = false;
  const fallback = await dispatch('/join/private-code');
  assert.equal(fallback.status, 503);
  assert.equal(fallback.headers.get('cache-control'), 'no-store');
  const html = await fallback.text();
  assert.match(html, /PubRush hors connexion/);
  assert.doesNotMatch(html, /private-code/);
  assert.deepEqual(requests, ['no-store', 'no-store']);
});
