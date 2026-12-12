const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');
const ts = require('../../mobile/node_modules/typescript');

const REPO_ROOT = path.resolve(__dirname, '../..');
const MOBILE_SRC = path.join(REPO_ROOT, 'mobile/src');
const PROXY_PATH = path.join(REPO_ROOT, 'docs/web-pilot-001/private-recette-proxy.mjs');

function loadMobileTsModule(filePath, mocks = {}, cache = new Map()) {
  const absPath = path.resolve(filePath);
  if (cache.has(absPath)) {
    return cache.get(absPath).exports;
  }

  const mod = new Module(absPath, module);
  mod.filename = absPath;
  mod.paths = Module._nodeModulePaths(path.dirname(absPath));
  cache.set(absPath, mod);

  mod.require = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(mocks, specifier)) {
      return mocks[specifier];
    }
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const base = path.resolve(path.dirname(absPath), specifier);
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return loadMobileTsModule(candidate, mocks, cache);
        }
      }
    }
    return require(specifier);
  };

  const source = fs.readFileSync(absPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: absPath,
  }).outputText;

  mod._compile(transpiled, absPath);
  return mod.exports;
}

function sendHttpRequest(port, reqPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function sendWsUpgrade(port, wsPath, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect({ host: '127.0.0.1', port }, () => {
      const extra = Object.entries(extraHeaders)
        .map(([k, v]) => `${k}: ${v}\r\n`)
        .join('');
      sock.write(
        `GET ${wsPath} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Upgrade: websocket\r\n` +
          `Connection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\n` +
          `Sec-WebSocket-Version: 13\r\n` +
          extra +
          `\r\n`
      );
    });
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\r\n\r\n')) {
        sock.destroy();
        resolve(buf.split('\r\n')[0]);
      }
    });
    sock.on('error', reject);
    setTimeout(() => {
      sock.destroy();
      resolve(buf.split('\r\n')[0] || 'TIMEOUT');
    }, 2000);
  });
}

test('[Codex C3 P1] private-recette-proxy enforces Tailscale-only / non-Funnel ACL and routes /api-proxy mobile REST/WSS cleanly', async () => {
  const proxyMod = await import(PROXY_PATH);

  // 1. IP & Tailscale / Funnel ACL checks
  assert.equal(proxyMod.isPrivateClientIp('127.0.0.1'), true);
  assert.equal(proxyMod.isPrivateClientIp('::1'), true);
  assert.equal(proxyMod.isPrivateClientIp('100.64.0.1'), true);
  assert.equal(proxyMod.isPrivateClientIp('100.88.12.34'), true);
  assert.equal(proxyMod.isPrivateClientIp('100.127.255.254'), true);
  assert.equal(proxyMod.isPrivateClientIp('::ffff:100.88.12.34'), true);
  assert.equal(proxyMod.isPrivateClientIp('fd7a:115c:a1e0::42'), true);
  assert.equal(proxyMod.isPrivateClientIp('192.168.1.42'), true);

  assert.equal(proxyMod.isPrivateClientIp('8.8.8.8'), false);
  assert.equal(proxyMod.isPrivateClientIp('198.51.100.7'), false);
  assert.equal(proxyMod.isPrivateClientIp('100.63.255.255'), false);
  assert.equal(proxyMod.isPrivateClientIp('100.128.0.1'), false);
  assert.equal(proxyMod.isPrivateClientIp('2001:4860:4860::8888'), false);
  assert.equal(proxyMod.isPrivateClientIp('fd::1'), false);

  // Behind tailscale serve (remoteAddress = 127.0.0.1), Tailnet XFF allowed, Funnel or public XFF denied!
  assert.equal(
    proxyMod.authorizeRecetteRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '100.88.12.34' },
    }).allowed,
    true
  );
  assert.equal(
    proxyMod.authorizeRecetteRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': 'fd7a:115c:a1e0::12' },
    }).allowed,
    true
  );
  assert.equal(
    proxyMod.authorizeRecetteRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'tailscale-funnel-request': '?1', 'x-forwarded-for': '100.88.12.34' },
    }).allowed,
    false
  );
  assert.equal(
    proxyMod.authorizeRecetteRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '8.8.8.8' },
    }).allowed,
    false
  );
  assert.equal(
    proxyMod.authorizeRecetteRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '100.88.12.34, 8.8.8.8' },
    }).allowed,
    false
  );
  assert.equal(
    proxyMod.authorizeRecetteRequest({
      socket: { remoteAddress: '8.8.8.8' },
      headers: {},
    }).allowed,
    false
  );

  // 2. Upstream resolution: /api-proxy/... -> API, while /login without prefix stays Web Next.js
  const apiUrl = new URL('http://127.0.0.1:18000');
  const webUrl = new URL('http://127.0.0.1:3001');
  assert.deepEqual(
    proxyMod.resolveUpstream('/api-proxy/login', apiUrl, webUrl, '/api-proxy'),
    { target: apiUrl, path: '/login', kind: 'api' }
  );
  assert.deepEqual(
    proxyMod.resolveUpstream('/api-proxy/register', apiUrl, webUrl, '/api-proxy'),
    { target: apiUrl, path: '/register', kind: 'api' }
  );
  assert.deepEqual(
    proxyMod.resolveUpstream('/api-proxy/check-username?username=alice', apiUrl, webUrl, '/api-proxy'),
    { target: apiUrl, path: '/check-username?username=alice', kind: 'api' }
  );
  assert.deepEqual(
    proxyMod.resolveUpstream('/api-proxy/ws/me?token=jwt123', apiUrl, webUrl, '/api-proxy'),
    { target: apiUrl, path: '/ws/me?token=jwt123', kind: 'api' }
  );
  assert.deepEqual(
    proxyMod.resolveUpstream('/api-proxy/ws/barathons/42?token=jwt123', apiUrl, webUrl, '/api-proxy'),
    { target: apiUrl, path: '/ws/barathons/42?token=jwt123', kind: 'api' }
  );
  assert.deepEqual(
    proxyMod.resolveUpstream('/api-proxy//login', apiUrl, webUrl, '/api-proxy'),
    { target: apiUrl, path: '/login', kind: 'api' }
  );
  assert.deepEqual(
    proxyMod.resolveUpstream('/login', apiUrl, webUrl, '/api-proxy'),
    { target: webUrl, path: '/login', kind: 'web' }
  );
  assert.deepEqual(
    proxyMod.resolveUpstream('/join/ABC123', apiUrl, webUrl, '/api-proxy'),
    { target: webUrl, path: '/join/ABC123', kind: 'web' }
  );
});

test('[Codex C3 P1] Real mobile REST & WSS clients route login/register/me/WS cleanly with EXPO_PUBLIC_API_URL=.../api-proxy', async (t) => {
  const proxyMod = await import(PROXY_PATH);
  const origApiUrl = process.env.EXPO_PUBLIC_API_URL;
  const origWebSocket = global.WebSocket;

  const SYNTHETIC_TOKEN = 'synthetic.mobile.jwt.c3_test';
  const apiHits = [];
  const webHits = [];
  const wsUpgrades = [];

  // Mock API target (simulating FastAPI)
  const apiServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      apiHits.push({ method: req.method, url: req.url, body: bodyStr });
      if (req.method === 'POST' && req.url === '/register') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 10, email: 'orga@test.local', username: 'Orga', is_admin: false }));
        return;
      }
      if (req.method === 'POST' && req.url === '/login') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: SYNTHETIC_TOKEN, token_type: 'bearer' }));
        return;
      }
      if (req.method === 'GET' && req.url === '/me') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 10, email: 'orga@test.local', username: 'Orga', is_admin: false }));
        return;
      }
      if (req.method === 'GET' && req.url === '/barathons/my/active') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 42, name: 'Recette Barathon', status: 'started', stops: [] }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'Not found' }));
    });
  });

  apiServer.on('upgrade', (req, socket) => {
    wsUpgrades.push(req.url);
    const acceptKey = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
    );
    socket.destroy();
  });

  // Mock Web target (simulating Next.js: /login serves HTML page, /register is 404 HTML!)
  const webServer = http.createServer((req, res) => {
    webHits.push({ method: req.method, url: req.url });
    if (req.url === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>Next.js Login Page</body></html>');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/html' });
    res.end('<html><body>Next.js 404</body></html>');
  });

  await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => webServer.listen(0, '127.0.0.1', r));
  const apiPort = apiServer.address().port;
  const webPort = webServer.address().port;

  const os = require('node:os');
  const tmpLog = path.join(os.tmpdir(), `pubrush-proxy-test-${process.pid}-${Date.now()}.log`);
  const { server: proxyServer, logger } = proxyMod.startPrivateRecetteProxy({
    listenHost: '127.0.0.1',
    listenPort: 0,
    apiTarget: `http://127.0.0.1:${apiPort}`,
    webTarget: `http://127.0.0.1:${webPort}`,
    apiPrefix: '/api-proxy',
    logFile: tmpLog,
  });
  await new Promise((r) => proxyServer.once('listening', r));
  const proxyPort = proxyServer.address().port;

  t.after(() => {
    if (origApiUrl === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = origApiUrl;
    global.WebSocket = origWebSocket;
    proxyServer.close();
    logger.close();
    apiServer.close();
    webServer.close();
    try { fs.unlinkSync(tmpLog); } catch {}
  });

  // A. Verify real mobile modules with Tailscale /api-proxy URL formation
  process.env.EXPO_PUBLIC_API_URL = 'https://mac-recette.tailnet.ts.net/api-proxy';
  const capturedWsUrls = [];
  global.WebSocket = class CaptureWs {
    constructor(url) {
      capturedWsUrls.push(url);
      this.readyState = 0;
    }
    close() { this.readyState = 3; }
  };
  const sharedMocks = {
    'expo-router': { router: { replace: () => {} } },
    './authStorage': {
      clearSession: async () => {},
      getAccessToken: async () => SYNTHETIC_TOKEN,
    },
    './photoMysteryEvents': { emitPhotoMysteryEvent: () => {} },
  };
  const tsApiMod = loadMobileTsModule(path.join(MOBILE_SRC, 'lib/api.ts'), sharedMocks);
  const tsWsMod = loadMobileTsModule(
    path.join(MOBILE_SRC, 'features/active_barathon/services/webSocket.service.ts'),
    sharedMocks
  );
  assert.equal(tsApiMod.API_BASE_URL, 'https://mac-recette.tailnet.ts.net/api-proxy');
  tsWsMod.connectUserSocket({
    apiBaseUrl: tsApiMod.API_BASE_URL,
    token: SYNTHETIC_TOKEN,
    onMessage: () => {},
  });
  tsWsMod.connectBarathonSocket({
    apiBaseUrl: tsApiMod.API_BASE_URL,
    token: SYNTHETIC_TOKEN,
    barathonId: 42,
    onMessage: () => {},
  });
  tsWsMod.disconnectUserSocket();
  tsWsMod.disconnectBarathonSocket();
  assert.deepEqual(capturedWsUrls, [
    `wss://mac-recette.tailnet.ts.net/api-proxy/ws/me?token=${encodeURIComponent(SYNTHETIC_TOKEN)}`,
    `wss://mac-recette.tailnet.ts.net/api-proxy/ws/barathons/42?token=${encodeURIComponent(SYNTHETIC_TOKEN)}`,
  ]);

  // B. Execute REAL mobile REST calls through the live private proxy WITH /api-proxy
  process.env.EXPO_PUBLIC_API_URL = `http://127.0.0.1:${proxyPort}/api-proxy`;
  const liveApiMod = loadMobileTsModule(path.join(MOBILE_SRC, 'lib/api.ts'), sharedMocks, new Map());
  const liveClientMod = loadMobileTsModule(path.join(MOBILE_SRC, 'lib/apiClient.ts'), sharedMocks, new Map());

  const regRes = await liveApiMod.registerUser({
    email: 'orga@test.local',
    username: 'Orga',
    password: 'Password123!',
  });
  assert.equal(regRes.username, 'Orga');

  const loginRes = await liveApiMod.loginUser({
    email: 'orga@test.local',
    password: 'Password123!',
  });
  assert.equal(loginRes.access_token, SYNTHETIC_TOKEN);

  const meRes = await liveApiMod.fetchMe(SYNTHETIC_TOKEN);
  assert.equal(meRes.id, 10);

  const activeRes = await liveClientMod.authenticatedJsonRequest('/barathons/my/active');
  assert.equal(activeRes.id, 42);

  assert.equal(webHits.length, 0, 'Mobile calls with /api-proxy MUST NEVER hit Next.js web routes');
  assert.deepEqual(
    apiHits.map((h) => `${h.method} ${h.url}`),
    ['POST /register', 'POST /login', 'GET /me', 'GET /barathons/my/active']
  );

  // C. Contrast: WITHOUT /api-proxy, mobile login/register hit Next.js webTarget and FAIL!
  process.env.EXPO_PUBLIC_API_URL = `http://127.0.0.1:${proxyPort}`;
  const brokenApiMod = loadMobileTsModule(path.join(MOBILE_SRC, 'lib/api.ts'), sharedMocks, new Map());
  await assert.rejects(
    () => brokenApiMod.registerUser({ email: 'a@b.c', username: 'abc', password: 'Password123!' }),
    /Erreur serveur/
  );
  assert.ok(webHits.some((h) => h.url === '/register'), 'Without /api-proxy, /register mistakenly routes to Next.js web');

  // D. Live WS upgrades through /api-proxy + Tailscale/Funnel ACL enforcement
  const wsMeOk = await sendWsUpgrade(proxyPort, `/api-proxy/ws/me?token=${SYNTHETIC_TOKEN}`, {
    'X-Forwarded-For': '100.88.12.34',
  });
  const wsBarOk = await sendWsUpgrade(proxyPort, `/api-proxy/ws/barathons/42?token=${SYNTHETIC_TOKEN}`, {
    'X-Forwarded-For': '100.88.12.34',
  });
  assert.match(wsMeOk, /^HTTP\/1\.1 101/);
  assert.match(wsBarOk, /^HTTP\/1\.1 101/);
  assert.deepEqual(wsUpgrades, [
    `/ws/me?token=${SYNTHETIC_TOKEN}`,
    `/ws/barathons/42?token=${SYNTHETIC_TOKEN}`,
  ]);

  // Tailscale Funnel enabled or public XFF MUST be denied 403 on BOTH HTTP and WS!
  const funnelHttp = await sendHttpRequest(proxyPort, '/api-proxy/login', {
    method: 'POST',
    headers: { 'Tailscale-Funnel-Request': '?1', 'X-Forwarded-For': '100.88.12.34' },
    body: '{}',
  });
  assert.equal(funnelHttp.status, 403);

  const publicXffHttp = await sendHttpRequest(proxyPort, '/join', {
    headers: { 'X-Forwarded-For': '8.8.8.8' },
  });
  assert.equal(publicXffHttp.status, 403);

  const funnelWs = await sendWsUpgrade(proxyPort, `/api-proxy/ws/me?token=${SYNTHETIC_TOKEN}`, {
    'Tailscale-Funnel-Request': '?1',
    'X-Forwarded-For': '100.88.12.34',
  });
  assert.match(funnelWs, /^HTTP\/1\.1 403/);

  const publicXffWs = await sendWsUpgrade(proxyPort, `/api-proxy/ws/me?token=${SYNTHETIC_TOKEN}`, {
    'X-Forwarded-For': '8.8.8.8',
  });
  assert.match(publicXffWs, /^HTTP\/1\.1 403/);

  // Tailnet HTTP with Funnel disabled succeeds!
  const tailnetWeb = await sendHttpRequest(proxyPort, '/login', {
    headers: { 'X-Forwarded-For': '100.88.12.34' },
  });
  assert.equal(tailnetWeb.status, 200);
  assert.match(tailnetWeb.body, /Next\.js Login Page/);

  // E. Zero JWT leak in proxy log
  await new Promise((r) => setTimeout(r, 50));
  const proxyLog = fs.readFileSync(tmpLog, 'utf8');
  assert.equal(proxyLog.includes(SYNTHETIC_TOKEN), false, 'Proxy log MUST NEVER leak synthetic JWT');
  assert.match(proxyLog, /Bearer \[REDACTED\]/);
  assert.match(proxyLog, /token=\[REDACTED\]/);
});

test('[Codex C3 P1] Production URLs and EAS Preview CI distribution remain preserved', () => {
  const mobileEnv = fs.readFileSync(path.join(REPO_ROOT, 'mobile/.env'), 'utf8');
  assert.match(mobileEnv, /^EXPO_PUBLIC_API_URL=https:\/\/api\.pubrush\.com$/m);
  assert.match(mobileEnv, /^EXPO_PUBLIC_WEB_URL=https:\/\/pubrush\.com\/photo-capture$/m);

  const easJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'mobile/eas.json'), 'utf8'));
  assert.equal(easJson.build.preview.channel, 'preview');

  const appJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'mobile/app.json'), 'utf8'));
  assert.equal(appJson.expo.owner, 'pubrush-tester');

  const deployYml = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/deploy.yml'), 'utf8');
  assert.match(deployYml, /EXPO_PUBLIC_API_URL:\s*https:\/\/api\.pubrush\.com/);
  assert.match(deployYml, /EXPO_PUBLIC_WEB_URL:\s*https:\/\/pubrush\.com\/photo-capture/);
  assert.match(deployYml, /eas update --branch preview --environment preview/);

  const inviteModal = fs.readFileSync(
    path.join(REPO_ROOT, 'mobile/src/features/active_barathon/components/InviteFriendsModal.tsx'),
    'utf8'
  );
  assert.match(inviteModal, /https:\/\/pubrush\.com\/join\//);

  const reportMd = fs.readFileSync(
    path.join(REPO_ROOT, 'docs/web-pilot-001/REPORT.md'),
    'utf8'
  );
  assert.match(reportMd, /EXPO_PUBLIC_API_URL=https:\/\/<hôte>\.ts\.net\/api-proxy/);
  assert.match(reportMd, /NEXT_PUBLIC_API_URL="https:\/\/<hôte>\.ts\.net\/api-proxy"/);
  assert.match(reportMd, /tailscale funnel status/);
});
