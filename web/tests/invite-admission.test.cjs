const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { NextRequest } = require('next/server');

const source = path.resolve(__dirname, '../src');
function load(relative, cache = new Map()) {
  const file = path.join(source, relative);
  if (cache.has(file)) return cache.get(file).exports;
  const mod = new Module(file, module);
  cache.set(file, mod);
  mod.paths = module.paths;
  mod.require = name => {
    if (name.startsWith('@/')) return load(name.slice(2) + '.ts', cache);
    if (name.startsWith('.')) return load(path.relative(source, path.resolve(path.dirname(file), name + '.ts')), cache);
    return require(name);
  };
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, file);
  return mod.exports;
}
const { POST } = load('app/join/api/admission/route.ts');

const origin = 'https://admission.example.test';
const endpoint = origin + '/join/api/admission';
const state = { id: 'a'.repeat(32), status: 'pending' };
process.env.PUBRUSH_WEB_ORIGIN = origin;

test('guest proof is established before submission and survives a lost operation response', async (t) => {
  const calls = [];
  const previous = process.env.PUBRUSH_ADMISSION_API_URL;
  process.env.PUBRUSH_ADMISSION_API_URL = 'https://backend.example.test';
  t.after(() => {
    if (previous === undefined) delete process.env.PUBRUSH_ADMISSION_API_URL;
    else process.env.PUBRUSH_ADMISSION_API_URL = previous;
  });
  t.mock.method(global, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init });
    if (calls.length === 1) throw new Error('lost response');
    return Response.json(state, { status: 202 });
  });

  function send(action, cookie, extra = {}, from = origin) {
    return POST(new NextRequest(endpoint, {
      method: 'POST', headers: { Origin: from, ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'RUSH-TEST', action, ...extra }),
    }));
  }

  assert.equal((await send('prepare', undefined, { username: 'Invité' }, 'https://other.invalid')).status, 403);
  const prepared = await send('prepare', undefined, { username: 'Invité' });
  assert.equal(calls.length, 0);
  const header = prepared.headers.get('Set-Cookie');
  assert.match(header, /HttpOnly/i);
  assert.match(header, /Secure/i);
  assert.match(header, /SameSite=strict/i);
  assert.match(header, /Path=\/join\/api\/admission/i);
  const cookie = header.split(';')[0];
  assert.deepEqual(await prepared.json(), { prepared: true });

  const uncertain = await send('status', cookie);
  assert.equal(uncertain.status, 503);
  assert.equal(uncertain.headers.get('Set-Cookie'), null);
  const recovered = await send('status', cookie);
  assert.equal(recovered.status, 202);
  assert.deepEqual(await recovered.json(), state);
  assert.equal(calls[0].init.headers['X-Admission-Key'], calls[1].init.headers['X-Admission-Key']);
  assert.match(calls[1].init.headers['X-Admission-Key'], /^[\w-]{43}$/);
  assert.equal(calls[1].url, 'https://backend.example.test/barathons/admissions');
  assert(!calls[1].url.includes(calls[1].init.headers['X-Admission-Key']));
  assert.equal(calls[1].init.redirect, 'error');
  assert.equal((await send('ws-ticket', cookie, { id: '/private' })).status, 400);
  assert.equal((await send('https://other.invalid', cookie)).status, 400);
  assert.equal(calls.length, 2);
});

test('approved browser admission forwards only the session cookie and returns the cookie contract', async (t) => {
  const sessionCookie = '__Host-pubrush_session=' + 'A'.repeat(43);
  const proof = Buffer.from(JSON.stringify({ key: 'G'.repeat(43), username: 'Invité' })).toString('base64url');
  const name = 'pubrush_admission_' + require('node:crypto').createHash('sha256').update('RUSH-TEST').digest('hex').slice(0, 24);
  const attributes = '; Path=/; HttpOnly; Secure; SameSite=Strict';
  const user = { id: 17, username: 'Invité', is_guest: true };
  const sensitive = 'unexpected-legacy-secret';
  const fetch = t.mock.method(global, 'fetch', async (url, init) => {
    assert.match(String(url), /\/barathons\/admissions\/[a-f0-9]{32}\/web-session$/);
    assert.deepEqual(init.headers, { 'X-Admission-Key': 'G'.repeat(43), Origin: origin, Cookie: sessionCookie });
    const headers = new Headers();
    headers.append('Set-Cookie', sessionCookie + attributes);
    headers.append('Set-Cookie', 'unrelated=session');
    return Response.json({ user, csrf_token: 'csrf', expires_at: 'date', access_token: sensitive }, { headers });
  });

  function send(action, fetchSite = 'same-origin') {
    return POST(new NextRequest(endpoint, {
      method: 'POST',
      headers: { Origin: origin, 'Sec-Fetch-Site': fetchSite, Cookie: `${name}=${proof}; ${sessionCookie}; other=private` },
      body: JSON.stringify({ code: 'RUSH-TEST', action, id: state.id }),
    }));
  }
  assert.equal((await send('web-session', 'same-site')).status, 403);
  assert.equal((await send('session')).status, 400);
  const response = await send('web-session');
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(response.headers.getSetCookie(), [sessionCookie + attributes]);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { user, csrf_token: 'csrf', expires_at: 'date' });
});
