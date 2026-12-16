// Run against the compiled local web app. Only loopback endpoints are allowed.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { mkdtempSync, rmSync, openSync, closeSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { once } = require('node:events');
const { createServer } = require('node:net');

const root = resolve(__dirname, '../..');
const API = 'http://localhost:18671';
const WEB = 'http://localhost:18672';
const workspace = mkdtempSync(join(tmpdir(), 'pubrush-admissions-'));
const children = [];
let phase = "démarrage isolé";
const log = openSync(join(workspace, 'services.log'), 'a');

function launch(binary, args, folder, extra = {}) {
  const child = spawn(binary, args, {
    cwd: join(root, folder), stdio: ['ignore', log, log],
    env: { ...process.env, ...extra, NODE_OPTIONS: '--dns-result-order=ipv4first' },
  });
  child.on('error', () => {});
  children.push(child);
  return child;
}

async function stop() {
  for (const child of children.reverse()) {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) continue;
    const finished = once(child, 'exit');
    child.kill('SIGTERM');
    const killed = setTimeout(() => child.kill('SIGKILL'), 2500);
    await finished.catch(() => {});
    clearTimeout(killed);
  }
  closeSync(log);
  rmSync(workspace, { recursive: true, force: true });
}

async function request(path, { token, data, method = data ? 'POST' : 'GET' } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(API + path, { method, headers, body: data ? JSON.stringify(data) : undefined, redirect: 'error' });
}

async function account(username) {
  const data = { email: `${username}@example.com`, username, password: randomBytes(20).toString('hex') };
  const registration = await request('/register', { data });
  assert.equal(registration.status, 201);
  const identity = await registration.json();
  const response = await request('/login', { data: { email: data.email, password: data.password } });
  assert.equal(response.status, 200);
  return { id: identity.id, token: (await response.json()).access_token };
}

async function barathon(token, mode, label) {
  const response = await request('/barathons', {
    token, data: {
      name: label, invitation_mode: mode, start_datetime: new Date().toISOString(),
      end_datetime: new Date(Date.now() + 3600000).toISOString(),
      travel_time_between_bars_minutes: 4, max_time_in_bar_minutes: 20,
      stops: [{ name: 'Étape privée', latitude: 43.6, longitude: 1.44, stop_order: 1 }],
    },
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function waitReady(url) {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1000), redirect: 'error' })).ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw Error('A local service failed its readiness check.');
}

async function requireFreeLoopbackPort(port) {
  const listener = createServer();
  listener.listen(port, '127.0.0.1');
  await once(listener, 'listening');
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
}

async function main() {
  const { chromium } = require(process.env.PUBRUSH_PLAYWRIGHT_MODULE || 'playwright');
  await Promise.all([requireFreeLoopbackPort(18671), requireFreeLoopbackPort(18672)]);
  const nonce = randomBytes(32).toString('hex');
  const api = launch(process.env.PUBRUSH_TEST_PYTHON || 'python3', ['-c', [
    'from app.main import app',
    'from app.db import engine, Base',
    'from pathlib import Path',
    'from sqlalchemy import text',
    'import os',
    'nonce = os.environ["PUBRUSH_ADMISSION_TEST_NONCE"]',
    'assert engine.url.database == os.environ["PUBRUSH_ADMISSION_TEST_DB"]',
    'assert Path(engine.url.database).name == "admissions.sqlite"',
    'import uvicorn',
    'Base.metadata.create_all(bind=engine)',
    'with engine.begin() as conn:',
    '    conn.execute(text("CREATE TABLE admission_test_identity (nonce TEXT NOT NULL)"))',
    '    conn.execute(text("INSERT INTO admission_test_identity VALUES (:value)"), {"value": nonce})',
    '@app.get("/__admission_test_identity")',
    'def identify():',
    '    with engine.connect() as conn:',
    '        return conn.execute(text("SELECT nonce FROM admission_test_identity")).scalar_one()',
    'uvicorn.run(app, host="127.0.0.1", port=18671, access_log=False, log_level="warning")',
  ].join('\n')], 'backend', {
    DATABASE_URL: `sqlite:///${join(workspace, 'admissions.sqlite')}`, PYTHON_DOTENV_DISABLED: '1',
    PUBRUSH_ADMISSION_TEST_DB: join(workspace, 'admissions.sqlite'), PUBRUSH_ADMISSION_TEST_NONCE: nonce,
    ALLOWED_ORIGINS: WEB, PHOTO_MYSTERY_ENABLED: 'false', TESTING: 'true', JWT_SECRET_KEY: randomBytes(48).toString('hex'),
  });
  const web = launch(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '18672'], 'web', {
    NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_API_URL: API, PUBRUSH_ADMISSION_API_URL: API,
  });
  await Promise.all([waitReady(API + '/health'), waitReady(WEB + '/join')]);
  const proofResponse = await request('/__admission_test_identity');
  assert.equal(await proofResponse.json(), nonce);
  assert.equal(api.exitCode, null);
  assert.equal(web.exitCode, null);
  const browser = await chromium.launch({ executablePath: process.env.PUBRUSH_CHROMIUM || undefined, headless: true });
  const origins = new Set([API, WEB]);
  async function context() {
    const value = await browser.newContext({ serviceWorkers: 'block' });
    await value.route('**/*', route => origins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    await value.routeWebSocket('**/*', ws => {
      if (new URL(ws.url()).host === 'localhost:18671') ws.connectToServer();
      else ws.close();
    });
    return value;
  }
  const guestContext = await context();
  try {
    phase = "compatibilité des routes historiques";
    const organizer = await account('OrgaInvite');
    const delegate = await account('DelegueInvite');
    const manual = await barathon(organizer.token, 'manual_approval', 'Tournée sur approbation');
    const open = await barathon(organizer.token, 'open_code', 'Tournée ouverte');
    assert.equal((await request('/barathons/join-guest', { data: { join_code: manual.join_code, username: 'Client ancien' } })).status, 409);
    assert.equal((await request('/barathons/join-guest', { data: { join_code: open.join_code, username: 'Client ancien' } })).status, 201);
    await request(`/barathons/${manual.id}/participants`, {
      token: organizer.token, data: { participant_user_ids: [delegate.id] },
    });

    phase = "délégation organisateur";
    const adminContext = await context();
    await adminContext.addInitScript(token => localStorage.setItem('pubrush_token', token), organizer.token);
    const admin = await adminContext.newPage();
    admin.on('dialog', dialog => dialog.accept());
    await admin.goto(WEB + '/participants');
    await admin.getByLabel('Barathon').selectOption(String(manual.id));
    await admin.getByRole('button', { name: 'Nommer co-hôte' }).click();
    await admin.getByRole('button', { name: 'Rétrograder' }).waitFor();

    phase = "création du cookie invité et perte de la réponse";
    const guest = await guestContext.newPage();
    const urls = [];
    const sockets = [];
    guest.on('request', request => urls.push(request.url()));
    guest.on('websocket', ws => sockets.push(ws.url()));
    await guest.addInitScript(() => {
      globalThis.admissionGpsStarts = 0;
      const watch = navigator.geolocation.watchPosition.bind(navigator.geolocation);
      navigator.geolocation.watchPosition = (...args) => { globalThis.admissionGpsStarts++; return watch(...args); };
    });
    const roomUrl = WEB + `/join/${manual.join_code}`;
    let loseResponse = false;
    await guest.route('**/join/api/admission', async route => {
      const data = route.request().postDataJSON();
      if (loseResponse && data.action === 'status' && !data.id) {
        loseResponse = false;
        const response = await route.fetch({ maxRedirects: 0 });
        assert.equal(response.status(), 202);
        await route.abort();
      } else {
        await route.continue();
      }
    });
    await guest.goto(roomUrl);
    await guest.getByLabel('Ton prénom ou pseudo').fill('Invité reprise');
    loseResponse = true;
    const prepareResponse = guest.waitForResponse(response => {
      const request = response.request();
      return response.url() === WEB + '/join/api/admission' && request.postDataJSON()?.action === 'prepare';
    });
    await guest.getByRole('button', { name: 'Demander à rejoindre' }).click();
    const prepared = await prepareResponse;
    assert.equal(prepared.status(), 200, 'Le navigateur doit recevoir la préparation.');
    const attributes = await prepared.headerValue('set-cookie');
    assert(attributes && /HttpOnly/i.test(attributes) && /; Secure/i.test(attributes) && /SameSite=Strict/i.test(attributes),
      'La préparation doit envoyer un cookie HttpOnly, Secure et SameSite Strict.');
    await guest.getByRole('alert').waitFor();
    const cookie = (await guestContext.cookies()).find(value => value.name.startsWith('pubrush_admission_'));
    assert(cookie?.httpOnly, 'Le navigateur doit garder la preuve dans un cookie HttpOnly.');
    const proof = JSON.parse(Buffer.from(decodeURIComponent(cookie.value), 'base64url').toString('utf8')).key;
    phase = "rechargement de la demande et confinement";
    await guest.reload();
    await guest.getByRole('heading', { name: 'Demande en attente' }).waitFor();
    await admin.getByText('Demandes en attente (1)').waitFor();
    assert.equal(await guest.evaluate(() => globalThis.admissionGpsStarts), 0);
    assert.equal(await guest.evaluate(() => localStorage.length), 0);
    assert(!urls.some(url => /\/barathons\/\d+/.test(url)) && !sockets.some(url => url.includes('/ws/barathons/')),
      'La page en attente ne doit ni charger de détails privés ni ouvrir le salon.');
    assert(![...urls, ...sockets].some(url => url.includes(proof)), "La preuve ne doit apparaître dans aucune URL.");

    phase = "approbation par co-hôte et reprise de session";
    const delegateContext = await context();
    await delegateContext.addInitScript(token => localStorage.setItem('pubrush_token', token), delegate.token);
    const cohost = await delegateContext.newPage();
    await cohost.goto(WEB + '/participants');
    await cohost.getByRole('button', { name: 'Accepter' }).click();
    await guest.bringToFront();
    const identity = guest.getByText('Invité reprise', { exact: true });
    await identity.waitFor();
    await guest.reload();
    await identity.waitFor();
    assert.equal(await guest.evaluate(() => localStorage.length), 0);

    phase = 'révocation, rétrogradation et rotation';
    const row = admin.getByRole('listitem').filter({ hasText: 'Invité reprise' });
    await row.getByRole('button', { name: 'Retirer l’accès' }).click();
    await guest.bringToFront();
    await guest.getByText(/retiré de ce barathon|session est expirée|session a expiré|accès.*retiré/i).first().waitFor();
    await guest.reload();
    await guest.getByText(/demande est annulée.*accès a été retiré/i).waitFor();
    await admin.getByRole('button', { name: 'Rétrograder' }).click();
    await cohost.getByText('Demandes en attente (0)').waitFor({ state: 'hidden' });
    await admin.getByRole('button', { name: 'Régénérer le code' }).click();
    await admin.getByText(`Invitation · ${manual.join_code}`).waitFor({ state: 'hidden' });
    assert.equal((await request(`/barathons/by-code/${manual.join_code}`)).status, 404);
    await Promise.all([guestContext.close(), delegateContext.close(), adminContext.close()]);

    phase = 'mesure de quatre demandes et annulation';
    const measured = await barathon(organizer.token, 'manual_approval', 'Mesure salle d’attente');
    const rss = child => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)], { encoding: 'utf8' }).trim());
    const before = [rss(api), rss(web)];
    const views = await Promise.all(Array.from({ length: 4 }, async (_, index) => {
      const isolated = await context();
      const page = await isolated.newPage();
      const rest = [];
      const rooms = [];
      page.on('request', req => { if (req.url() === WEB + '/join/api/admission') rest.push(req.url()); });
      page.on('websocket', socket => rooms.push(socket.url()));
      await page.goto(WEB + `/join/${measured.join_code}`);
      await page.getByLabel('Ton prénom ou pseudo').fill(`Mesure ${index}`);
      await page.getByRole('button', { name: 'Demander à rejoindre' }).click();
      await page.getByRole('heading', { name: 'Demande en attente' }).waitFor();
      await page.waitForFunction(() => document.visibilityState === 'visible');
      return { isolated, page, rest, rooms };
    }));
    await new Promise(resolve => setTimeout(resolve, 2000));
    const baseline = views.map(view => view.rest.length);
    await new Promise(resolve => setTimeout(resolve, 17000)); // Includes one heartbeat interval.
    views.forEach((value, i) => {
      assert.equal(value.rest.length, baseline[i]);
      assert.equal(value.rooms.length, 1);
      assert(value.rooms[0].includes('/ws/admissions/'), 'La mesure ne doit compter que les sockets d’attente.');
    });
    const after = [rss(api), rss(web)];
    await views[0].page.getByRole('button', { name: 'Annuler ma demande' }).click();
    await views[0].page.getByText(/demande est annulée/).waitFor();
    await Promise.all(views.map(view => view.isolated.close()));
    console.log(`PASS legacy/new, cookie reload, lost response, co_host, revocation, rotation, cancel. Four waiting sockets, 0 periodic REST over 17 s, RSS KiB API/web ${before.join('/')} → ${after.join('/')}.`);
  } finally {
    await browser.close();
  }
}

main().catch(failure => {
  // Avoid printing Playwright request details, which may contain a session token or short ticket.
  const location = failure.stack?.split('\n').find(line => line.includes('qualify-admissions.cjs:'));
  console.error(phase, failure.name, failure.message.split('\n')[0], location?.trim() ?? '');
  process.exitCode = 1;
}).finally(stop);
