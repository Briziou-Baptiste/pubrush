const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { NextRequest } = require('next/server');

const route = path.resolve(__dirname, '../src/app/join/api/admission/route.ts');
const mod = new Module(route, module);
mod.paths = module.paths;
mod._compile(ts.transpileModule(fs.readFileSync(route, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, route);
const { POST } = mod.exports;

const origin = 'https://admission.example.test';
const endpoint = origin + '/join/api/admission';
const state = { id: 'a'.repeat(32), status: 'pending' };

test('guest proof is established before submission and survives a lost operation response', async (t) => {
  const calls = [];
  const previous = process.env.PUBRUSH_ADMISSION_API_URL;
  process.env.PUBRUSH_ADMISSION_API_URL = 'https://backend.example.test';
  t.after(() => {
    if (previous === undefined) delete process.env.PUBRUSH_ADMISSION_API_URL;
    else process.env.PUBRUSH_ADMISSION_API_URL = previous;
  });
  t.mock.method(global, 'fetch', async (url, init) => {
    calls.push({ url, init });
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
