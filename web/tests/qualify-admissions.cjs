// Run against the compiled local web app. Only loopback endpoints are allowed.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { mkdtempSync, rmSync, openSync, closeSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { once } = require('node:events');
const { createServer } = require('node:net');
const http = require('node:http');
const https = require('node:https');

const root = resolve(__dirname, '../..');
const API = 'http://localhost:18671';
const NEXT = 'http://127.0.0.1:18672';
const WEB = 'https://localhost:18673';
const workspace = mkdtempSync(join(tmpdir(), 'pubrush-admissions-'));
const children = [];
let edge;
let betaAdminToken;
const betaAdminEmail = "beta-admin-fixture@example.com";
const betaAdminPassword = randomBytes(24).toString("hex");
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
  edge?.close();
  edge?.closeAllConnections();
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
  const invitation = await request('/admin/beta-invitations', { token: betaAdminToken, data: {} });
  assert.equal(invitation.status, 201);
  const registration = await request('/register', { data: { ...data, beta_invite_code: (await invitation.json()).code } });
  assert.equal(registration.status, 201);
  const identity = await registration.json();
  const response = await request('/login', { data: { email: data.email, password: data.password } });
  assert.equal(response.status, 200);
  return { id: identity.id, token: (await response.json()).access_token, email: data.email, password: data.password };
}

async function barathon(token, mode, label, days = 0) {
  const start = Date.now() + days * 86_400_000;
  const response = await request('/barathons', {
    token, data: {
      name: label, invitation_mode: mode, start_datetime: new Date(start).toISOString(),
      end_datetime: new Date(start + 3600000).toISOString(),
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

async function loopbackEdge() {
  const key = join(workspace, 'tls.key');
  const cert = join(workspace, 'tls.crt');
  execFileSync('openssl', ['req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
    '-keyout', key, '-out', cert], { stdio: 'ignore' });

  function upstream(req) {
    const isApi = req.url.startsWith('/api/');
    return http.request(isApi ? API : NEXT, {
      method: req.method,
      path: isApi ? req.url.slice(4) : req.url,
      headers: { ...req.headers, 'x-forwarded-host': 'localhost:18673', 'x-forwarded-proto': 'https' },
    });
  }

  edge = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    if (req.url === '/previous-sw.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
      res.end("self.addEventListener('install', event => event.waitUntil(caches.open('pubrush-brand-v1')));");
      return;
    }
    const proxy = upstream(req);
    proxy.on('response', answer => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); });
    proxy.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(proxy);
  });
  edge.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/api/ws/')) { socket.destroy(); return; }
    const proxy = upstream(req);
    proxy.on('response', answer => {
      socket.end(`HTTP/1.1 ${answer.statusCode} Rejected\r\nConnection: close\r\n\r\n`);
      answer.resume();
    });
    proxy.on('upgrade', (answer, remote, pending) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\n');
      const headers = [];
      for (let i = 0; i < answer.rawHeaders.length; i += 2) headers.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
      socket.write(headers.join('\r\n') + '\r\n\r\n');
      if (pending.length) socket.write(pending);
      if (head.length) remote.write(head);
      socket.on('error', () => remote.destroy());
      remote.on('error', () => socket.destroy());
      socket.on('close', () => remote.destroy());
      remote.on('close', () => socket.destroy());
      socket.pipe(remote).pipe(socket);
    });
    proxy.on('error', () => socket.destroy());
    proxy.end();
  });
  edge.listen(18673, '127.0.0.1');
  await once(edge, 'listening');
}

async function main() {
  const { chromium } = require(process.env.PUBRUSH_PLAYWRIGHT_MODULE || 'playwright');
  await Promise.all([requireFreeLoopbackPort(18671), requireFreeLoopbackPort(18672), requireFreeLoopbackPort(18673)]);
  const nonce = randomBytes(32).toString('hex');
  const api = launch(process.env.PUBRUSH_TEST_PYTHON || 'python3', ['-c', [
    'from app.main import app',
    'from app.db import engine, Base',
    'from pathlib import Path',
    'from sqlalchemy import event, text',
    'import os',
    'nonce = os.environ["PUBRUSH_ADMISSION_TEST_NONCE"]',
    'assert engine.url.database == os.environ["PUBRUSH_ADMISSION_TEST_DB"]',
    'assert Path(engine.url.database).name == "admissions.sqlite"',
    'import uvicorn',
    'event.listen(engine, "connect", lambda connection, _: connection.execute("PRAGMA foreign_keys=ON"))',
    'Base.metadata.create_all(bind=engine)',
    'from app.models import User',
    'from app.security import hash_password',
    'from app.db import SessionLocal',
    'with SessionLocal() as db:',
    '    db.add(User(email=os.environ["PUBRUSH_BETA_ADMIN_EMAIL"], username="BetaAdminFixture", password_hash=hash_password(os.environ["PUBRUSH_BETA_ADMIN_PASSWORD"]), is_admin=True))',
    '    db.commit()',
    'from app.api.routes import bars',
    'from app.schemas import BarSearchResult',
    'import json',
    'for index, (lat, lon) in enumerate([(43.6045, 1.444), (43.6062, 1.4465)]):',
    '    venue = BarSearchResult(name="Synthetic public venue", latitude=lat, longitude=lon, stop_type="bar")',
    '    bars._set_osm_public_source(venue, "N", index + 9000000, "amenity", "bar")',
    '    bars._register_public_venues([venue])',
    'original_http = bars._http_get_json',
    'def simulated_ors(url, data_encoded=None, headers=None, timeout=6):',
    '    if url != bars.OPENROUTESERVICE_DEFAULT_URL:',
    '        return original_http(url, data_encoded, headers, timeout)',
    '    coords = json.loads(data_encoded)["coordinates"]',
    '    assert coords == [[1.444, 43.6045], [1.4465, 43.6062]]',
    '    return {"features": [{"geometry": {"type": "LineString", "coordinates": coords}, "properties": {"segments": [{"distance": 320, "duration": 240}], "way_points": [0, 1]}}]}',
    'bars._http_get_json = simulated_ors',
    'with engine.begin() as conn:',
    '    conn.execute(text("CREATE TABLE admission_test_identity (nonce TEXT NOT NULL)"))',
    '    conn.execute(text("INSERT INTO admission_test_identity VALUES (:value)"), {"value": nonce})',
    '@app.get("/__admission_test_identity")',
    'def identify():',
    '    with engine.connect() as conn:',
    '        return conn.execute(text("SELECT nonce FROM admission_test_identity")).scalar_one()',
    'from fastapi import HTTPException',
    '@app.post("/__admission_test_beta_policy")',
    'def change_test_beta_policy(body: dict):',
    '    if body.get("nonce") != nonce or body.get("value") not in ("true", "false"):',
    '        raise HTTPException(403)',
    '    os.environ["BETA_INVITE_ONLY"] = body["value"]',
    '    return {"beta_invite_only": body["value"] == "true"}',
    'uvicorn.run(app, host="127.0.0.1", port=18671, access_log=False, log_level="warning")',
  ].join('\n')], 'backend', {
    DATABASE_URL: `sqlite:///${join(workspace, 'admissions.sqlite')}`, PYTHON_DOTENV_DISABLED: '1',
    BETA_INVITE_ONLY: 'true', PUBRUSH_BETA_ADMIN_EMAIL: betaAdminEmail, PUBRUSH_BETA_ADMIN_PASSWORD: betaAdminPassword,
    PUBRUSH_ADMISSION_TEST_DB: join(workspace, 'admissions.sqlite'), PUBRUSH_ADMISSION_TEST_NONCE: nonce,
    OPENROUTESERVICE_ENABLED: 'true', OPENROUTESERVICE_API_KEY: 'synthetic-test-key', OPENROUTESERVICE_DIRECTIONS_URL: 'https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson',
    ALLOWED_ORIGINS: WEB, WEB_AUTH_ORIGIN: WEB, PHOTO_MYSTERY_ENABLED: 'false', TESTING: 'true', JWT_SECRET_KEY: randomBytes(48).toString('hex'),
  });
  const web = launch(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '18672'], 'web', {
    NEXT_TELEMETRY_DISABLED: '1', PUBRUSH_ADMISSION_API_URL: API, PUBRUSH_WEB_ORIGIN: WEB,
  });
  await Promise.all([waitReady(API + '/health'), waitReady(NEXT + '/join')]);
  const proofResponse = await request('/__admission_test_identity');
  assert.equal(await proofResponse.json(), nonce);
  assert.equal(api.exitCode, null);
  assert.equal(web.exitCode, null);
  const adminLogin = await request('/login', { data: { email: betaAdminEmail, password: betaAdminPassword } });
  assert.equal(adminLogin.status, 200);
  betaAdminToken = (await adminLogin.json()).access_token;
  await loopbackEdge();
  const browser = await chromium.launch({
    executablePath: process.env.PUBRUSH_CHROMIUM || undefined, headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--ignore-certificate-errors'],
  });
  async function context() {
    const value = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: true });
    await value.route('**/*', route => new URL(route.request().url()).origin === WEB ? route.continue() : route.abort());
    return value;
  }
  async function webLogin(browserContext, identity) {
    const response = await browserContext.request.post(WEB + '/api/auth/login', {
      headers: { Origin: WEB }, data: { email: identity.email, password: identity.password },
    });
    assert.equal(response.status(), 200);
    const payload = await response.json();
    assert.equal(payload.user.id, identity.id);
    assert.equal(payload.access_token, undefined);
    const cookie = (await browserContext.cookies()).find(value => value.name === '__Host-pubrush_session');
    assert(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Strict');
    return payload;
  }

  async function qualifyPrivateBeta() {
    phase = 'inscription bêta web et administration';
    const staff = await context();
    const member = await context();
    try {
      const signedIn = await staff.request.post(WEB + '/api/auth/login', {
        headers: { Origin: WEB }, data: { email: betaAdminEmail, password: betaAdminPassword },
      });
      assert.equal(signedIn.status(), 200);
      const staffPage = await staff.newPage();
      await staffPage.goto(WEB + '/admin/beta-invitations');
      await staffPage.getByRole('button', { name: 'Créer une invitation' }).click();
      const issued = staffPage.getByLabel('Nouveau code bêta');
      await issued.waitFor();
      const code = await issued.inputValue();
      await staffPage.getByRole('button', { name: 'Fermer' }).click();
      const identity = { username: 'BetaChromium', email: 'beta-chromium@example.com', password: randomBytes(20).toString('hex') };
      assert.equal((await request('/register', { data: identity })).status, 403);
      const page = await member.newPage();
      await page.goto(WEB + '/login');
      await page.getByRole('button', { name: 'Créer un compte' }).click();
      await page.getByLabel('Code d’invitation bêta').waitFor();
      await page.getByLabel('Nom d’utilisateur').fill(identity.username);
      await page.getByLabel('Adresse email').fill(identity.email);
      await page.getByLabel('Mot de passe', { exact: true }).fill(identity.password);
      await page.getByLabel('Code d’invitation bêta').fill(code);
      await page.getByRole('button', { name: 'Créer mon compte' }).click();
      await page.waitForURL(WEB + '/app');
      const session = await member.request.get(WEB + '/api/auth/session');
      assert.equal(session.status(), 200);
      const memberSession = await session.json();
      const identityId = memberSession.user.id;
      assert.equal((await request('/register', { data: { ...identity, username: 'BetaReplay', email: 'replay@example.com', beta_invite_code: code } })).status, 403);
      assert.equal((await member.request.get(WEB + '/api/admin/beta-invitations')).status(), 403);
      assert.equal((await member.request.get(WEB + '/admin/beta-invitations', { maxRedirects: 0 })).status(), 307);
      const native = await request('/login', { data: { email: identity.email, password: identity.password } });
      assert.equal(native.status, 200);
      const token = (await native.json()).access_token;
      const room = await barathon(token, 'open_code', 'Tournée bêta Chromium');
      // Keep a dedicated real browser WebSocket alive on a public page, so an
      // application redirect cannot turn revocation into a client-side close.
      const socketPage = await member.newPage();
      await socketPage.goto(WEB + '/legal');
      await socketPage.evaluate(async ({ csrf, roomId }) => {
        const ticketResponse = await fetch('/api/auth/ws-ticket', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ scope: 'barathon', barathon_id: roomId }),
        });
        if (!ticketResponse.ok) throw new Error('Unable to issue beta WebSocket ticket');
        const { ticket } = await ticketResponse.json();
        const socket = new WebSocket(`wss://${location.host}/api/ws/barathons/${roomId}`, ['pubrush.v1', `ticket.${ticket}`]);
        globalThis.betaSocketClose = new Promise(resolve => socket.addEventListener('close', event => resolve(event.code), { once: true }));
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Missing beta WebSocket PONG')), 8000);
          socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'PING', ping_id: 'beta-c1' })));
          socket.addEventListener('message', event => {
            const message = JSON.parse(event.data);
            if (message.type === 'PONG' && message.ping_id === 'beta-c1') { clearTimeout(timer); resolve(); }
          });
          socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Beta WebSocket failed')); }, { once: true });
        });
      }, { csrf: memberSession.csrf_token, roomId: room.id });
      await staffPage.goto(WEB + '/admin/users');
      const row = staffPage.getByRole('row').filter({ hasText: identity.username });
      staffPage.once('dialog', dialog => dialog.accept());
      await row.getByRole('button', { name: 'Révoquer l’accès' }).click();
      await row.getByText('accès révoqué', { exact: false }).waitFor();
      assert.equal((await request('/me', { token })).status, 401);
      assert.equal((await member.request.get(WEB + '/api/auth/session')).status(), 401);
      assert.equal(await socketPage.evaluate(() => Promise.race([
        globalThis.betaSocketClose,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Revoked WebSocket remained open')), 8000)),
      ])), 1008);
      assert(identityId > 0);
      console.log('PASS private beta registration via Chromium, admin issuance, web/native access and active WebSocket 1008 revocation');

      phase = 'transition des inscriptions publiques';
      const changed = await request('/__admission_test_beta_policy', { data: { nonce, value: 'false' } });
      assert.equal(changed.status, 200);
      try {
        const publicContext = await context();
        try {
          const publicPage = await publicContext.newPage();
          await publicPage.goto(WEB + '/login');
          const [policy] = await Promise.all([
            publicPage.waitForResponse(response => response.url() === WEB + '/api/register' && response.request().method() === 'GET'),
            publicPage.getByRole('button', { name: 'Créer un compte' }).click(),
          ]);
          assert.deepEqual(await policy.json(), { beta_invite_only: false });
          assert.equal(await publicPage.getByLabel('Code d’invitation bêta').count(), 0);
          await publicPage.getByLabel('Nom d’utilisateur').fill('PublicChromium');
          await publicPage.getByLabel('Adresse email').fill('public-chromium@example.com');
          await publicPage.getByLabel('Mot de passe', { exact: true }).fill(randomBytes(20).toString('hex'));
          await publicPage.getByRole('button', { name: 'Créer mon compte' }).click();
          await publicPage.waitForURL(WEB + '/app');
          assert.equal((await publicContext.request.get(WEB + '/api/auth/session')).status(), 200);
          assert.equal((await request('/me', { token })).status, 401);
          assert.equal((await request('/login', { data: { email: identity.email, password: identity.password } })).status, 401);
          const history = await staff.request.get(WEB + '/api/admin/beta-invitations');
          assert.equal(history.status(), 200);
          assert((await history.json()).some(invitation => invitation.user_id === identityId && invitation.used_at));
        } finally { await publicContext.close(); }
      } finally {
        const restored = await request('/__admission_test_beta_policy', { data: { nonce, value: 'true' } });
        assert.equal(restored.status, 200);
      }
      console.log('PASS public registration switch without invitation; expired access stays revoked and beta history is retained');
    } finally { await staff.close(); await member.close(); }
  }

  async function qualifyRouting() {
    phase = "qualification routage + session web réelle";
    const organizer = await account('OrgaRouting');
    const start = Date.now() + 86400000;
    const created = await request('/barathons', { token: organizer.token, data: {
      name: 'Circuit routage C2', invitation_mode: 'manual_approval',
      start_datetime: new Date(start).toISOString(), end_datetime: new Date(start + 3600000).toISOString(),
      travel_time_between_bars_minutes: 4, max_time_in_bar_minutes: 20,
      stops: [
        { name: 'Venue A', latitude: 43.6045, longitude: 1.444, stop_order: 1, stop_type: 'bar' },
        { name: 'Venue B', latitude: 43.6062, longitude: 1.4465, stop_order: 2, stop_type: 'bar' },
      ],
    }});
    assert.equal(created.status, 201);
    const id = (await created.json()).id;
    const browserContext = await context();
    try {
      const session = await webLogin(browserContext, organizer);
      const denied = await browserContext.request.post(WEB + '/api/bars/route', {
        headers: { Origin: WEB }, data: { barathon_id: id },
      });
      assert.equal(denied.status(), 403);
      const page = await browserContext.newPage();
      // Observe the actual backend response; never fulfill or intercept the route endpoint.
      const waiting = page.waitForResponse(response => response.url() === WEB + '/api/bars/route'
        && response.request().method() === 'POST');
      await page.goto(WEB + '/app/planned/' + id);
      const response = await waiting;
      assert.equal(response.status(), 200);
      assert(response.request().headers()['x-csrf-token'] === session.csrf_token);
      const body = await response.json();
      assert.equal(body.provider, 'openrouteservice');
      assert.equal(body.summary.walking_count, 1);
      await page.getByText('Piéton réel', { exact: true }).waitFor();
      console.log('PASS routing: real browser session, CSRF denied/accepted, ORS-only mock, real backend response');
    } finally { await browserContext.close(); }
  }

  if (process.env.PUBRUSH_ROUTING_ONLY === "1") {
    try { await qualifyRouting(); } finally { await browser.close(); }
    return;
  }

  if (process.env.PUBRUSH_EXPENSES_ONLY === "1") {
    phase = "qualification historique et dépenses";
    try { await require('./expenses-history.cjs').expensesHistory({ WEB, context, account, request, webLogin }); }
    finally { await browser.close(); }
    return;
  }

  if (process.env.PUBRUSH_ACTIVE_ONLY === "1") {
    phase = "qualification barathon actif";
    try { await require('./active.cjs').active({ WEB, context, account, request, webLogin }); }
    finally { await browser.close(); }
    return;
  }

  if (process.env.PUBRUSH_PLANNING_ONLY === "1") {
    phase = "qualification planification";
    try { await require('./planning.cjs').planning({ WEB, context, account, request, webLogin }); }
    finally { await browser.close(); }
    return;
  }

  if (process.env.PUBRUSH_PWA_ONLY === "1") {
    try { await require('./pwa-browser.cjs').qualifyPwa({ WEB, browser, account, webLogin }); }
    finally { await browser.close(); }
    return;
  }
  try {
    await qualifyPrivateBeta();
    phase = 'installation PWA et perte de connexion';
    await require('./pwa-browser.cjs').qualifyPwa({ WEB, browser, account, webLogin });
  } catch (error) {
    await browser.close();
    throw error;
  }
  await qualifyRouting();
  phase = "recette membre et file d’admission temps réel";
  const recipeHost = await account('RecipeHost');
  const recipeMember = await account('RecipeMember');
  const recipeEvent = await barathon(recipeHost.token, 'manual_approval', 'Recette membre', 1);
  const recipeOpen = await barathon(recipeHost.token, 'open_code', 'Recette libre', 2);
  const hostBrowser = await context();
  const memberBrowser = await context();
  try {
    await webLogin(hostBrowser, recipeHost);
    await webLogin(memberBrowser, recipeMember);
    const hostPage = await hostBrowser.newPage();
    await hostPage.goto(WEB + `/participants?barathon=${recipeEvent.id}&from=planned`);
    await hostPage.getByRole('status').filter({ hasText: 'Demandes en attente' }).waitFor();
    assert.match(await hostPage.getByRole('status').filter({ hasText: 'Demandes en attente' }).innerText(), /\(0\)/);
    const memberPage = await memberBrowser.newPage();
    await memberPage.goto(WEB + '/join/' + recipeEvent.join_code);
    await memberPage.getByRole('button', { name: 'Demander à rejoindre' }).click();
    await memberPage.getByText('Demande en attente de confirmation.').waitFor();
    await memberPage.reload();
    await memberPage.getByText('Demande en attente de confirmation.').waitFor();
    await hostPage.bringToFront();
    await hostPage.getByText('RecipeMember', { exact: true }).waitFor();
    assert.match(await hostPage.getByRole('status').filter({ hasText: 'Demandes en attente' }).innerText(), /\(1\)/);
    await hostPage.getByRole('button', { name: 'Accepter', exact: true }).click();
    await hostPage.getByRole('button', { name: 'Retirer l’accès', exact: true }).waitFor();
    await memberPage.bringToFront();
    await memberPage.waitForURL(WEB + `/app/planned/${recipeEvent.id}`);
    const identity = await (await memberBrowser.request.get(WEB + '/api/auth/session')).json();
    assert.equal(identity.user.id, recipeMember.id);
    assert.equal(identity.user.is_guest, false);
    await memberPage.goto(WEB + '/join/' + recipeOpen.join_code);
    await memberPage.getByRole('heading', { name: 'Recette libre', exact: true }).waitFor();
    await memberPage.getByRole('button', { name: 'Rejoindre avec mon compte' }).click();
    await memberPage.waitForURL(WEB + `/app/planned/${recipeOpen.id}`);
    assert.equal((await (await memberBrowser.request.get(WEB + '/api/auth/session')).json()).user.id, recipeMember.id);
    if (process.env.PUBRUSH_SHOTS) {
      await hostPage.setViewportSize({ width: 390, height: 844 });
      await hostPage.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-admissions-recette-390.png'), fullPage:true});
    }
    await hostPage.getByRole('link', { name: 'Retour au barathon', exact: true }).click();
    await hostPage.waitForURL(WEB + `/app/planned/${recipeEvent.id}`);
    console.log('PASS WEB-RECIPE-001: member admission, pending cookie resume, live queue, approval, open preview and unchanged member identity');
  } finally { await hostBrowser.close(); await memberBrowser.close(); }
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
    await adminContext.addInitScript(() => {
      localStorage.setItem('pubrush_token', 'obsolete-credential');
      sessionStorage.setItem('admin_token', 'obsolete-admin-credential');
    });
    const organizerSession = await webLogin(adminContext, organizer);
    assert.equal((await adminContext.request.post(WEB + '/api/auth/ws-ticket', {
      headers: { Origin: WEB }, data: { scope: 'me' },
    })).status(), 403, 'The same-origin endpoint still checks CSRF.');
    const memberAdminPage = await adminContext.request.get(WEB + '/admin', { maxRedirects: 0 });
    assert.equal(memberAdminPage.status(), 307);
    assert.equal(memberAdminPage.headers().location, WEB + '/app');
    const admin = await adminContext.newPage();
    admin.on('dialog', dialog => dialog.accept());
    await admin.goto(WEB + '/participants');
    await admin.getByLabel('Barathon').waitFor();
    assert.equal(await admin.evaluate(() => localStorage.getItem('pubrush_token')), null);
    assert.equal(await admin.evaluate(() => sessionStorage.getItem('admin_token')), null);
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
    await webLogin(delegateContext, delegate);
    const cohost = await delegateContext.newPage();
    await cohost.goto(WEB + '/participants');
    await cohost.getByRole('button', { name: 'Accepter' }).click();
    await guest.bringToFront();
    const identity = guest.getByText('Invité reprise', { exact: true });
    await identity.waitFor();
    await guest.getByText('En direct', { exact: true }).waitFor();
    const authenticatedSocketUrl = WEB.replace('https:', 'wss:') + `/api/ws/barathons/${manual.id}`;
    assert(sockets.includes(authenticatedSocketUrl));
    const guestCookie = (await guestContext.cookies()).find(value => value.name === '__Host-pubrush_session');
    assert(guestCookie?.httpOnly && guestCookie.secure);
    await guest.reload();
    await identity.waitFor();
    await guest.getByText('En direct', { exact: true }).waitFor();
    assert.equal((await guestContext.cookies()).find(value => value.name === '__Host-pubrush_session')?.value, guestCookie.value);
    assert(![...urls, ...sockets].some(url => url.includes(guestCookie.value) || /[?&]token=/i.test(url)));
    assert.equal(await guest.evaluate(() => localStorage.length), 0);

    const guestSession = await (await guestContext.request.get(WEB + '/api/auth/session')).json();
    assert.equal((await guestContext.request.delete(WEB + '/api/me', {
      headers: { Origin: WEB, 'X-CSRF-Token': guestSession.csrf_token },
    })).status(), 403);
    const guestDeletePage = await guestContext.newPage();
    await guestDeletePage.goto(WEB + '/delete-account');
    await guestDeletePage.locator('#email').waitFor();
    assert.equal(await guestDeletePage.getByText(/Connecté en tant que @Invité reprise|@pubrush\.local/i).count(), 0);
    await guestDeletePage.goto(WEB + '/app');
    await guestDeletePage.waitForURL(WEB + '/login');
    await guestDeletePage.close();
    assert.equal((await guestContext.request.get(WEB + '/api/auth/session')).status(), 200);

    phase = 'révocation, rétrogradation et rotation';
    const row = admin.getByRole('listitem').filter({ hasText: 'Invité reprise' });
    await row.getByRole('button', { name: 'Retirer l’accès' }).click();
    await guest.bringToFront();
    await guest.getByText(/retiré de ce barathon|session est expirée|session a expiré|accès.*retiré/i).first().waitFor();
    await guest.reload();
    await guest.getByText(/demande est annulée.*accès a été retiré/i).waitFor();
    const demotion = admin.waitForResponse(response => response.request().method() === 'PATCH' &&
      new URL(response.url()).pathname === `/api/barathons/${manual.id}/participants/${delegate.id}/role`);
    await admin.getByRole('button', { name: 'Rétrograder' }).click();
    assert.equal((await demotion).status(), 200);
    await cohost.bringToFront();
    await cohost.getByRole('button', { name: 'Actualiser' }).click();
    await cohost.getByText('Demandes en attente (0)').waitFor({ state: 'hidden' });
    await admin.bringToFront();
    await admin.getByRole('button', { name: 'Actualiser' }).click();
    await admin.getByRole('button', { name: 'Régénérer le code' }).click();
    await admin.getByText(`Invitation · ${manual.join_code}`).waitFor({ state: 'hidden' });
    assert.equal((await request(`/barathons/by-code/${manual.join_code}`)).status, 404);
    const signedOut = await adminContext.request.post(WEB + '/api/auth/logout', {
      headers: { Origin: WEB, 'X-CSRF-Token': organizerSession.csrf_token },
    });
    assert.equal(signedOut.status(), 204);
    assert.equal((await adminContext.request.get(WEB + '/api/auth/session')).status(), 401);
    await Promise.all([guestContext.close(), delegateContext.close(), adminContext.close()]);

    phase = 'autorisation administrateur et suppression de compte web';
    const staff = await account('StaffQualif');
    execFileSync(process.env.PUBRUSH_TEST_PYTHON || 'python3', ['-c', [
      'import sqlite3, sys',
      'with sqlite3.connect(sys.argv[1]) as db:',
      '    db.execute("UPDATE users SET is_admin = 1 WHERE id = ?", (int(sys.argv[2]),))',
    ].join('\n'), join(workspace, 'admissions.sqlite'), String(staff.id)], { stdio: 'ignore' });
    phase = 'planification et calendrier';
    await require('./planning.cjs').planning({ WEB, context, account, request, webLogin });
    phase = 'pilotage du barathon actif';
    await require('./active.cjs').active({ WEB, context, account, request, webLogin });
    phase = 'tableau de bord et navigation membre';
    await require('./member-space.cjs').memberSpace({ WEB, context, account, barathon, request, staff });
    phase = 'historique et dépenses';
    await require('./expenses-history.cjs').expensesHistory({ WEB, context, account, request, webLogin });
    phase = 'autorisation administrateur et suppression de compte web';
    const staffContext = await context();
    const staffSession = await webLogin(staffContext, staff);
    assert.equal((await staffContext.request.get(WEB + '/admin', { maxRedirects: 0 })).status(), 200);
    assert.equal((await staffContext.request.get(WEB + '/api/admin/stats')).status(), 200);
    assert.equal((await staffContext.request.get(WEB + '/delete-account')).status(), 200);
    assert.equal((await staffContext.request.delete(WEB + '/api/me', { headers: { Origin: WEB } })).status(), 403);
    const deleted = await staffContext.request.delete(WEB + '/api/me', {
      headers: { Origin: WEB, 'X-CSRF-Token': staffSession.csrf_token },
    });
    assert.equal(deleted.status(), 200);
    assert.equal((await staffContext.request.get(WEB + '/api/auth/session')).status(), 401);
    const anonymousAdminPage = await staffContext.request.get(WEB + '/admin', { maxRedirects: 0 });
    assert.equal(anonymousAdminPage.headers().location, WEB + '/admin/login');
    assert.equal((await staffContext.request.get(WEB + '/admin/login')).status(), 200);
    await staffContext.close();

    if (process.env.PUBRUSH_ADMISSIONS_SMOKE === '1') {
      console.log('PASS session cookie, CSRF, same-origin WSS, reload, revoke, logout, admissions, admin and account deletion.');
      return;
    }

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
  const location = failure.stack?.split('\n').find(line => /(?:member-space|planning|active|pwa-browser|qualify-admissions)\.cjs:\d+/.test(line));
  console.error(phase, failure.name, failure.message.split('\n')[0], location?.trim() ?? '');
  process.exitCode = 1;
}).finally(stop);
