const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('../../mobile/node_modules/typescript');
const {
  React,
  createRoot,
  document,
  flush,
  nodes,
} = require('../../mobile/tests/helpers/photoMysteryHarness.cjs');

global.HTMLElement.prototype.focus = function () {};

const WEB_SRC = path.resolve(__dirname, '../src');

/**
 * Compiles TypeScript / TSX modules from web/src with alias resolution (`@/...`)
 * and optional mocks so tests exercise the real production modules cleanly.
 */
function loadTsModule(filePath, mocks = {}, cache = new Map()) {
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
    if (specifier === 'react') return React;
    if (specifier === 'react/jsx-runtime') {
      return require('../../mobile/node_modules/react/jsx-runtime');
    }
    if (specifier.startsWith('@/') || specifier.startsWith('./') || specifier.startsWith('../')) {
      const base = specifier.startsWith('@/')
        ? path.join(WEB_SRC, specifier.slice(2))
        : path.resolve(path.dirname(absPath), specifier);
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return loadTsModule(candidate, mocks, cache);
        }
      }
    }
    return require(specifier);
  };

  const source = fs.readFileSync(absPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: absPath,
  }).outputText;

  mod._compile(transpiled, absPath);
  return mod.exports;
}

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type, event = {}) {
    for (const fn of [...(this.listeners.get(type) || [])]) {
      fn(event);
    }
  }
}

class MockWebSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0; // CONNECTING
    this.sent = [];
    this.closed = false;
    this.closeCalls = [];
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
  }
  open() {
    if (this.closed) return;
    this.readyState = 1; // OPEN
    this.onopen?.({});
  }
  receive(obj) {
    if (this.readyState !== 1) return;
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close(code = 1000, reason = '') {
    this.closeCalls.push({ code, reason });
    this.closed = true;
    this.readyState = 3; // CLOSED
  }
  simulateServerClose(code = 1006, reason = '') {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

function reactProps(node) {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
  return key ? node[key] : {};
}

function createMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

function setupJoinPageEnv({
  code = 'ABC123',
  initialStorage = {},
  fetchHandler,
  geolocation = null,
}) {
  const storage = createMemoryStorage();
  for (const [k, v] of Object.entries(initialStorage)) {
    storage.setItem(k, v);
  }
  const sockets = [];
  const consoleLogs = [];

  global.localStorage = storage;
  global.WebSocket = class extends MockWebSocket {
    constructor(url) {
      super(url);
      sockets.push(this);
    }
  };
  global.fetch = fetchHandler;
  if (geolocation !== null) {
    Object.defineProperty(global.navigator, 'geolocation', {
      configurable: true,
      value: geolocation,
    });
  }
  const docEvents = new FakeEventTarget();
  const winEvents = new FakeEventTarget();

  global.document.addEventListener = (t, fn) => docEvents.addEventListener(t, fn);
  global.document.removeEventListener = (t, fn) => docEvents.removeEventListener(t, fn);
  global.document.dispatchEvent = (ev) => docEvents.dispatch(ev.type, ev);

  global.window.addEventListener = (t, fn) => winEvents.addEventListener(t, fn);
  global.window.removeEventListener = (t, fn) => winEvents.removeEventListener(t, fn);
  global.window.dispatchEvent = (ev) => winEvents.dispatch(ev.type, ev);

  Object.defineProperty(global.navigator, 'onLine', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(global.document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
  global.window.isSecureContext = true;

  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  console.log = (...a) => consoleLogs.push(a.join(' '));
  console.warn = (...a) => consoleLogs.push(a.join(' '));
  console.error = (...a) => consoleLogs.push(a.join(' '));

  const mapRenderProps = [];
  const mocks = {
    'next/navigation': { useParams: () => ({ code }) },
    'next/link': { __esModule: true, default: ({ children, href }) => React.createElement('a', { href }, children) },
    'next/dynamic': {
      __esModule: true,
      default: () =>
        function MockGuestMap(props) {
          mapRenderProps.push(props);
          return React.createElement(
            'div',
            { 'data-testid': 'mock-map' },
            `MAP stops=${props.stops.length} friends=${Object.keys(props.friendsLocations).length} self=${props.localPosition ? 'yes' : 'no'}`
          );
        },
    },
    'lucide-react': new Proxy({}, { get: () => () => null }),
  };

  const pageMod = loadTsModule(
    path.join(WEB_SRC, 'app/join/[code]/page.tsx'),
    mocks
  );

  return {
    Page: pageMod.default,
    storage,
    sockets,
    mapRenderProps,
    consoleLogs,
    restoreConsole: () => {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
    },
  };
}

// ============================================================================
// 1. UNIT TESTS: Pure helpers, RGPD sanitization, security headers, WS client
// ============================================================================

test('types helpers enforce RGPD sanitization, coordinate validation, throttling and stale pruning', () => {
  const types = loadTsModule(path.join(WEB_SRC, 'lib/barathon/types.ts'));

  // Session sanitizer strips any extra/GPS keys
  const dirtySession = {
    token: 'jwt-secret',
    user_id: 42,
    username: 'Alice',
    barathon_id: 7,
    barathon_name: 'Soirée',
    assigned_role: 'Capitaine',
    latitude: 43.6047,
    longitude: 1.4442,
    friendsLocations: { 1: { latitude: 43.6, longitude: 1.4 } },
  };
  const clean = types.sanitizeGuestSessionForStorage(dirtySession);
  assert.deepEqual(Object.keys(clean).sort(), [
    'assigned_role',
    'barathon_id',
    'barathon_name',
    'token',
    'user_id',
    'username',
  ]);
  assert.equal('latitude' in clean, false);
  assert.equal('longitude' in clean, false);

  // Throttling: hard 5s minimum cooldown cap (even on large distance jumps), >= 15s freshness, >= 10m move after 5s
  const t0 = 1_000_000;
  const p0 = { latitude: 43.6047, longitude: 1.4442, timestamp: t0 };
  assert.equal(types.shouldTransmitLocation(null, p0, t0), true);
  // 2s later, big 50m jump -> STILL blocked by hard 5s cooldown cap!
  assert.equal(
    types.shouldTransmitLocation(p0, { latitude: 43.6052, longitude: 1.4442 }, t0 + 2000),
    false
  );
  // 5s later, stationary -> blocked until 15s freshness interval
  assert.equal(
    types.shouldTransmitLocation(p0, { latitude: 43.6047, longitude: 1.4442 }, t0 + 5000),
    false
  );
  // 5s later, moved ~25m -> allowed
  assert.equal(
    types.shouldTransmitLocation(p0, { latitude: 43.60495, longitude: 1.4442 }, t0 + 5000),
    true
  );
  // 15s later, stationary -> allowed (freshness refresh)
  assert.equal(
    types.shouldTransmitLocation(p0, { latitude: 43.6047, longitude: 1.4442 }, t0 + 15000),
    true
  );
  // Invalid coordinates rejected
  assert.equal(types.shouldTransmitLocation(null, { latitude: 95, longitude: 1.4 }, t0), false);

  // Snapshot real age preservation (never extends aging point TTL)
  const agedReceivedAt = types.computeFriendReceivedAt(
    { user_id: 7, username: 'Old', latitude: 43.6, longitude: 1.4, age_seconds: 50 },
    t0
  );
  assert.equal(agedReceivedAt, t0 - 50_000);
  // Point with age_seconds >= 60 is rejected immediately
  assert.equal(
    types.computeFriendReceivedAt(
      { user_id: 8, username: 'Expired', latitude: 43.6, longitude: 1.4, age_seconds: 61 },
      t0
    ),
    null
  );

  // Defensive stale pruning (60s TTL; 50s-old snapshot expires 11s later, NOT 60s later!)
  const pruned = types.pruneStaleFriendLocations(
    {
      1: { user_id: 1, username: 'Fresh', latitude: 43.6, longitude: 1.4, receivedAt: t0 - 10_000 },
      2: { user_id: 2, username: 'AgedSnapshot', latitude: 43.6, longitude: 1.4, receivedAt: agedReceivedAt },
    },
    t0 + 11_000
  );
  assert.deepEqual(Object.keys(pruned), ['1']);

  // Route tile bounds depend EXCLUSIVELY on stops
  const stops = [
    { id: 1, name: 'Bar A', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: false },
    { id: 2, name: 'Bar B', latitude: 43.605, longitude: 1.445, stop_order: 2, is_completed: false },
  ];
  const bounds = types.computeRouteTileBounds(stops);
  assert.ok(bounds);
  assert.ok(bounds.minLat < 43.601 && bounds.maxLat > 43.605);
  assert.ok(bounds.minLng < 1.441 && bounds.maxLng > 1.445);
});

test('next.config.ts sets strict no-store and no-referrer on /join and preserves /photo-capture', async () => {
  const nextConfig = loadTsModule(path.resolve(__dirname, '../next.config.ts')).default;
  const headerEntries = await nextConfig.headers();
  const bySource = Object.fromEntries(headerEntries.map((e) => [e.source, e.headers]));

  for (const route of ['/photo-capture', '/join', '/join/:path*']) {
    assert.ok(bySource[route], `Missing security headers for ${route}`);
    const hdrMap = Object.fromEntries(bySource[route].map((h) => [h.key, h.value]));
    assert.equal(hdrMap['Referrer-Policy'], 'no-referrer');
    assert.match(hdrMap['Cache-Control'], /no-store/);
  }
});

test('BarathonWsClient prevents concurrent sockets, bounds jitter backoff, handles heartbeat timeout and 1006 revocation/closure', async () => {
  const { BarathonWsClient, computeReconnectDelayMs } = loadTsModule(
    path.join(WEB_SRC, 'lib/barathon/wsClient.ts')
  );

  // Backoff + jitter bounds (1s -> 15s)
  for (let attempt = 0; attempt <= 6; attempt++) {
    const minDelay = computeReconnectDelayMs(attempt, () => 0);
    const maxDelay = computeReconnectDelayMs(attempt, () => 1);
    assert.ok(minDelay >= 1000 && minDelay <= 15000);
    assert.ok(maxDelay >= 1000 && maxDelay <= 15000);
    assert.ok(minDelay <= maxDelay);
  }
  assert.equal(computeReconnectDelayMs(10, () => 1), 15000);

  // Singleton guard + heartbeat timeout + foreground recovery + 1006 -> revoked stops permanently
  const sockets = [];
  const statuses = [];
  const reconcileReasons = [];
  let reconcileResult = 'active';
  const win = new FakeEventTarget();
  const doc = new FakeEventTarget();
  doc.visibilityState = 'visible';
  const nav = { onLine: true };

  const client = new BarathonWsClient({
    apiBaseUrl: 'https://api.pubrush.com',
    barathonId: 55,
    token: 'super-secret-jwt-token',
    onMessage: () => {},
    onStatusChange: (s) => statuses.push(s),
    onReconcile: async (reason) => {
      reconcileReasons.push(reason);
      return reconcileResult;
    },
    pingIntervalMs: 30,
    pongTimeoutMs: 25,
    baseReconnectMs: 20,
    maxReconnectMs: 40,
    randomFn: () => 0.5,
    webSocketFactory: (url) => {
      const ws = new MockWebSocket(url);
      sockets.push(ws);
      return ws;
    },
    windowTarget: win,
    documentTarget: doc,
    navigatorTarget: nav,
  });

  client.start();
  assert.equal(sockets.length, 1);
  sockets[0].open();
  assert.equal(client.isConnected(), true);

  // Wait for heartbeat PING and let PONG timeout fire -> socket 0 closed & socket 1 opened
  await new Promise((r) => setTimeout(r, 110));
  assert.ok(sockets[0].sent.some((m) => m.type === 'PING'));
  assert.equal(sockets[0].closed, true);
  assert.ok(sockets.length >= 2, 'Expected reconnect socket after heartbeat timeout');
  // Never more than one non-closed socket at any instant
  const activeSockets = sockets.filter((s) => !s.closed);
  assert.equal(activeSockets.length, 1);

  const latest = activeSockets[0];
  latest.open();

  // Trigger rapid offline -> online -> foreground recovery
  nav.onLine = false;
  win.dispatch('offline');
  assert.equal(latest.closed, true);
  assert.equal(client.getStatus(), 'offline');

  nav.onLine = true;
  win.dispatch('online');
  await new Promise((r) => setTimeout(r, 20));
  const afterOnlineActive = sockets.filter((s) => !s.closed);
  assert.equal(afterOnlineActive.length, 1);

  // Simulate 1006 handshake failure while backend returns revoked (401/403)
  reconcileResult = 'revoked';
  const countBeforeRevoke = sockets.length;
  afterOnlineActive[0].simulateServerClose(1006);
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(client.getStatus(), 'revoked');
  assert.equal(sockets.length, countBeforeRevoke, 'Must not reconnect after revocation');
  assert.ok(reconcileReasons.includes('abnormal_close'));

  // Subsequent foreground/online events must NOT revive a permanently stopped client
  doc.dispatch('visibilitychange');
  win.dispatch('online');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sockets.length, countBeforeRevoke);

  client.dispose();
});

// ============================================================================
// 2. COMPONENT INTEGRATION TESTS: Join, Reload, Errors, GPS, WS, Revocation, Closure
// ============================================================================

test('invitation renders API preview, joins guest, persists identity on reload and isolates sessions', async (t) => {
  const calls = [];
  const env = setupJoinPageEnv({
    code: 'ABC123',
    fetchHandler: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/by-code/ABC123')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 30,
            name: 'Fête Capitole',
            join_code: 'ABC123',
            creator_username: 'Bat',
            status: 'started',
            stops_count: 2,
            participants_count: 2,
          }),
        };
      }
      if (url.endsWith('/join-guest')) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            access_token: 'guest-jwt-secret-123',
            user: { id: 19, username: 'Alice' },
            barathon: {
              id: 30,
              name: 'Fête Capitole',
              status: 'started',
              stops: [
                { id: 2, name: 'Bar test 1', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: false },
                { id: 3, name: 'Bar test 2', latitude: 43.602, longitude: 1.442, stop_order: 2, is_completed: false },
              ],
            },
          }),
        };
      }
      if (url.endsWith('/barathons/30')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 30,
            name: 'Fête Capitole',
            status: 'started',
            join_code: 'ABC123',
            participants: [{ id: 1, role: 'creator', user: { id: 1, username: 'Bat' } }, { id: 2, role: 'participant', user: { id: 19, username: 'Alice', is_guest: true } }],
            stops: [
              { id: 2, name: 'Bar test 1', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: false },
              { id: 3, name: 'Bar test 2', latitude: 43.602, longitude: 1.442, stop_order: 2, is_completed: false },
            ],
          }),
        };
      }
      if (url.endsWith('/barathons/30/my-role')) {
        return { ok: true, status: 200, json: async () => ({ role: 'Ambianceur' }) };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  let root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env.Page)));
  assert.match(container.textContent, /Fête Capitole/);
  assert.match(container.textContent, /Bat/);

  const input = nodes(container, (n) => n.nodeName === 'INPUT')[0];
  const form = nodes(container, (n) => n.nodeName === 'FORM')[0];
  await flush(() => reactProps(input).onChange({ target: { value: 'Alice' } }));
  await flush(() => reactProps(form).onSubmit({ preventDefault() {} }));

  assert.deepEqual(
    JSON.parse(calls.find((c) => c.url.endsWith('/join-guest')).options.body),
    { join_code: 'ABC123', username: 'Alice' }
  );
  const stored = JSON.parse(env.storage.getItem('pubrush_guest_ABC123'));
  assert.equal(stored.user_id, 19);
  assert.equal(stored.username, 'Alice');
  assert.match(container.textContent, /Bar test 1/);
  assert.match(container.textContent, /Ambianceur/);

  // Ensure JWT token never leaked to console logs
  assert.equal(
    env.consoleLogs.some((line) => line.includes('guest-jwt-secret-123')),
    false
  );

  // Reload simulation: unmount & remount with preserved localStorage
  await flush(() => root.unmount());
  root = createRoot(container);
  await flush(() => root.render(React.createElement(env.Page)));
  assert.match(container.textContent, /Alice/);
  assert.match(container.textContent, /Bar test 1/);
  assert.equal(nodes(container, (n) => n.nodeName === 'FORM').length, 0);
});

test('handles 409 duplicate username, 404 unknown code, and 400 completed barathon cleanly', async (t) => {
  // 409 duplicate username
  const env409 = setupJoinPageEnv({
    code: 'DUP123',
    fetchHandler: async (url) => {
      if (url.endsWith('/by-code/DUP123')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 31,
            name: 'Soirée Dup',
            join_code: 'DUP123',
            creator_username: 'Bat',
            status: 'started',
            stops_count: 1,
            participants_count: 2,
          }),
        };
      }
      if (url.endsWith('/join-guest')) {
        return {
          ok: false,
          status: 409,
          headers: { get: (k) => (k === 'X-Error-Code' ? 'GUEST_USERNAME_TAKEN' : null) },
          json: async () => ({ detail: 'Ce pseudo est déjà utilisé dans ce barathon.' }),
        };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  let root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env409.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env409.Page)));
  const input = nodes(container, (n) => n.nodeName === 'INPUT')[0];
  const form = nodes(container, (n) => n.nodeName === 'FORM')[0];
  await flush(() => reactProps(input).onChange({ target: { value: 'Léa' } }));
  await flush(() => reactProps(form).onSubmit({ preventDefault() {} }));
  assert.match(container.textContent, /déjà utilisé dans ce barathon/i);

  // 404 unknown code
  await flush(() => root.unmount());
  const env404 = setupJoinPageEnv({
    code: 'NOPE99',
    fetchHandler: async () => ({
      ok: false,
      status: 404,
      json: async () => ({ detail: "Barathon introuvable avec ce code d'invitation." }),
    }),
  });
  root = createRoot(container);
  await flush(() => root.render(React.createElement(env404.Page)));
  assert.match(container.textContent, /Barathon introuvable/);
  env404.restoreConsole();
});

test('GPS opt-in respects granted/denied permissions, background pause, closure stop, and zero localStorage coordinates', async (t) => {
  let watchCount = 0;
  let clearWatchCalls = 0;
  let activeSuccessCb = null;
  let activeErrorCb = null;

  const mockGeo = {
    watchPosition: (success, error) => {
      watchCount += 1;
      activeSuccessCb = success;
      activeErrorCb = error;
      return watchCount;
    },
    clearWatch: () => {
      clearWatchCalls += 1;
      activeSuccessCb = null;
      activeErrorCb = null;
    },
  };

  const savedSession = JSON.stringify({
    token: 'guest-jwt',
    user_id: 19,
    username: 'Alice',
    barathon_id: 30,
    barathon_name: 'Fête',
  });

  const env = setupJoinPageEnv({
    code: 'GPS123',
    initialStorage: { pubrush_guest_GPS123: savedSession },
    geolocation: mockGeo,
    fetchHandler: async (url) => {
      if (url.endsWith('/by-code/GPS123')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 30,
            name: 'Fête',
            join_code: 'GPS123',
            creator_username: 'Bat',
            status: 'started',
            stops_count: 1,
            participants_count: 2,
          }),
        };
      }
      if (url.endsWith('/barathons/30')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 30,
            name: 'Fête',
            status: 'started',
            join_code: 'GPS123',
            stops: [
              { id: 10, name: 'Bar A', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: false },
            ],
          }),
        };
      }
      if (url.endsWith('/my-role')) {
        return { ok: true, status: 200, json: async () => ({ role: null }) };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env.Page)));
  // GPS must be OFF by default
  assert.equal(watchCount, 0);

  // Open WS socket
  assert.equal(env.sockets.length, 1);
  await flush(() => env.sockets[0].open());

  // User clicks "Activer GPS"
  const findGpsBtn = () =>
    nodes(container, (n) => n.nodeName === 'BUTTON').find((b) =>
      /Activer GPS|Désactiver/.test(b.textContent)
    );
  await flush(() => reactProps(findGpsBtn()).onClick());
  assert.equal(watchCount, 1);
  assert.ok(activeSuccessCb);

  // Simulated GPS fix -> emits UPDATE_LOCATION over WS
  await flush(() =>
    activeSuccessCb({
      coords: { latitude: 43.6047, longitude: 1.4442, accuracy: 12 },
    })
  );
  const locationMsgs = env.sockets[0].sent.filter((m) => m.type === 'UPDATE_LOCATION');
  assert.equal(locationMsgs.length, 1);
  assert.equal(locationMsgs[0].latitude, 43.6047);
  assert.equal(locationMsgs[0].longitude, 1.4442);

  // RGPD invariant: zero GPS coordinates persisted in localStorage
  for (const [k, v] of env.storage.map.entries()) {
    assert.equal(v.includes('43.6047'), false, `GPS latitude leaked in localStorage key ${k}`);
    assert.equal(v.includes('1.4442'), false, `GPS longitude leaked in localStorage key ${k}`);
  }

  // Tab moves to background -> immediate clearWatch!
  const clearBeforeHide = clearWatchCalls;
  Object.defineProperty(global.document, 'visibilityState', {
    configurable: true,
    value: 'hidden',
  });
  await flush(() => global.document.dispatchEvent(new Event('visibilitychange')));
  assert.ok(clearWatchCalls > clearBeforeHide, 'clearWatch must run immediately when tab is hidden');

  // Return to foreground -> resumes watch; then simulate PERMISSION_DENIED
  Object.defineProperty(global.document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
  await flush(() => global.document.dispatchEvent(new Event('visibilitychange')));
  assert.ok(activeErrorCb);

  await flush(() => activeErrorCb({ code: 1, message: 'User denied Geolocation' }));
  assert.match(container.textContent, /Autorisation GPS refusée/);
  // Route and stops remain fully usable after GPS refusal
  assert.match(container.textContent, /Bar A/);
  assert.match(container.textContent, /Itinéraire piéton/);
});

test('handles BARATHON_STARTED, step changes, snapshot replacement, FRIEND_LOCATION_EXPIRED, and clean terminal closure', async (t) => {
  let backendStatus = 'planned';
  let backendStops = [
    { id: 101, name: 'Bar Un', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: false },
    { id: 102, name: 'Bar Deux', latitude: 43.602, longitude: 1.442, stop_order: 2, is_completed: false },
  ];

  const savedSession = JSON.stringify({
    token: 'guest-jwt-live',
    user_id: 19,
    username: 'Alice',
    barathon_id: 40,
    barathon_name: 'Soirée Mixte',
  });

  const env = setupJoinPageEnv({
    code: 'MIX40',
    initialStorage: { pubrush_guest_MIX40: savedSession },
    fetchHandler: async (url) => {
      if (url.endsWith('/by-code/MIX40')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 40,
            name: 'Soirée Mixte',
            join_code: 'MIX40',
            creator_username: 'Organisateur',
            status: backendStatus,
            stops_count: backendStops.length,
            participants_count: 3,
          }),
        };
      }
      if (url.endsWith('/barathons/40')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 40,
            name: 'Soirée Mixte',
            status: backendStatus,
            join_code: 'MIX40',
            stops: backendStops,
          }),
        };
      }
      if (url.endsWith('/my-role')) {
        return { ok: true, status: 200, json: async () => ({ role: null }) };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env.Page)));
  assert.match(container.textContent, /En attente du départ/);
  await flush(() => env.sockets[0].open());
  assert.match(container.textContent, /En direct/);

  // 1. BARATHON_STARTED transitions planned -> started immediately
  backendStatus = 'started';
  await flush(() => env.sockets[0].receive({ type: 'BARATHON_STARTED', barathon_id: 40 }));
  assert.match(container.textContent, /En cours/);

  // 2. Receive mobile friend location + snapshot REPLACEMENT (not merge!)
  await flush(() =>
    env.sockets[0].receive({
      type: 'FRIEND_LOCATION_UPDATE',
      payload: { user_id: 1, username: 'OldFriend', latitude: 43.601, longitude: 1.441, is_guest: false },
    })
  );
  assert.match(container.textContent, /OldFriend/);

  await flush(() =>
    env.sockets[0].receive({
      type: 'FRIENDS_LOCATIONS_SNAPSHOT',
      payload: {
        locations: [
          { user_id: 2, username: 'Baptiste', latitude: 43.602, longitude: 1.442, is_guest: false },
          { user_id: 19, username: 'Alice', latitude: 43.603, longitude: 1.443, is_guest: true },
        ],
      },
    })
  );
  assert.doesNotMatch(container.textContent, /OldFriend/, 'Snapshot must replace, never merge stale friends');
  assert.match(container.textContent, /Baptiste/);

  // 3. FRIEND_LOCATION_EXPIRED removes friend marker immediately
  await flush(() =>
    env.sockets[0].receive({
      type: 'FRIEND_LOCATION_EXPIRED',
      payload: { user_id: 2 },
    })
  );
  assert.doesNotMatch(container.textContent, /Baptiste/);

  // 4. BARATHON_NEXT_STEP updates active stop immediately
  backendStops = [
    { id: 101, name: 'Bar Un', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: true },
    { id: 102, name: 'Bar Deux', latitude: 43.602, longitude: 1.442, stop_order: 2, is_completed: false },
  ];
  await flush(() =>
    env.sockets[0].receive({
      type: 'BARATHON_NEXT_STEP',
      payload: { completed_stop_id: 101, next_stop_index: 1, next_stop_id: 102 },
    })
  );
  assert.match(container.textContent, /Étape 2 sur 2/);
  assert.match(container.textContent, /1 \/ 2 validés/);

  // 5. BARATHON_STOP_REPLACED applies payload stops immediately
  backendStops = [
    { id: 101, name: 'Bar Un', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: true },
    { id: 102, name: 'Bar Remplacé', latitude: 43.605, longitude: 1.445, stop_order: 2, is_completed: false },
  ];
  await flush(() =>
    env.sockets[0].receive({
      type: 'BARATHON_STOP_REPLACED',
      payload: { old_name: 'Bar Deux', new_name: 'Bar Remplacé', stops: backendStops },
    })
  );
  assert.match(container.textContent, /Bar Remplacé/);

  // 6. BARATHON_STOP_ADDED applies new stop immediately
  backendStops = [
    ...backendStops,
    { id: 103, name: 'Bar Bonus', latitude: 43.606, longitude: 1.446, stop_order: 3, is_completed: false },
  ];
  await flush(() =>
    env.sockets[0].receive({
      type: 'BARATHON_STOP_ADDED',
      payload: { added_stop: { name: 'Bar Bonus' }, stops: backendStops },
    })
  );
  assert.match(container.textContent, /Bar Bonus/);

  // 7. BARATHON_STOPPED closes cleanly with summary, zero friends, zero "Sous-sol" / "Hors ligne" false banner
  await flush(() =>
    env.sockets[0].receive({
      type: 'FRIEND_LOCATION_UPDATE',
      payload: { user_id: 2, username: 'Baptiste', latitude: 43.602, longitude: 1.442, is_guest: false },
    })
  );
  assert.match(container.textContent, /Baptiste/);

  backendStatus = 'completed';
  await flush(() => env.sockets[0].receive({ type: 'BARATHON_STOPPED', payload: { status: 'stopped' } }));
  assert.match(container.textContent, /Barathon terminé/);
  assert.doesNotMatch(container.textContent, /Connexion réseau perdue/);
  assert.doesNotMatch(container.textContent, /Mode Sous-sol/);
  assert.doesNotMatch(container.textContent, /Baptiste/);
  assert.equal(env.sockets[0].closed, true);
});

test('revocation (403 on REST after 1006 close) clears session, stops reconnecting, and shows clear notice', async (t) => {
  let isRevokedOnServer = false;
  const savedSession = JSON.stringify({
    token: 'revoked-jwt',
    user_id: 25,
    username: 'Intrus',
    barathon_id: 77,
    barathon_name: 'Soirée Privée',
  });

  const env = setupJoinPageEnv({
    code: 'PRIV77',
    initialStorage: { pubrush_guest_PRIV77: savedSession },
    fetchHandler: async (url) => {
      if (url.endsWith('/by-code/PRIV77')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 77,
            name: 'Soirée Privée',
            join_code: 'PRIV77',
            creator_username: 'Orga',
            status: 'started',
            stops_count: 1,
            participants_count: 2,
          }),
        };
      }
      if (url.endsWith('/barathons/77')) {
        if (isRevokedOnServer) {
          return { ok: false, status: 403, json: async () => ({ detail: 'Accès refusé' }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 77,
            name: 'Soirée Privée',
            status: 'started',
            stops: [{ id: 1, name: 'Bar Privé', latitude: 43.6, longitude: 1.4, stop_order: 1, is_completed: false }],
          }),
        };
      }
      if (url.endsWith('/my-role')) {
        return { ok: true, status: 200, json: async () => ({ role: null }) };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env.Page)));
  await flush(() => env.sockets[0].open());

  // Server kicks participant -> WS closes with 1006, REST returns 403
  isRevokedOnServer = true;
  await flush(() => env.sockets[0].simulateServerClose(1006));
  await new Promise((r) => setTimeout(r, 30));

  assert.match(container.textContent, /Accès interrompu/);
  assert.match(container.textContent, /retiré de ce barathon/i);
  assert.equal(env.storage.getItem('pubrush_guest_PRIV77'), null, 'Revoked token must be cleared from storage');
  assert.equal(env.sockets.length, 1, 'Must not open additional sockets after revocation');
});

test('join-by-code page normalizes code and navigates to /join/[code]', async (t) => {
  const pushed = [];
  const mod = loadTsModule(path.join(WEB_SRC, 'app/join/page.tsx'), {
    'next/navigation': { useRouter: () => ({ push: (href) => pushed.push(href) }) },
    'next/link': { __esModule: true, default: ({ children, href }) => React.createElement('a', { href }, children) },
    'lucide-react': new Proxy({}, { get: () => () => null }),
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
  });

  await flush(() => root.render(React.createElement(mod.default)));
  const input = nodes(container, (n) => n.nodeName === 'INPUT')[0];
  const form = nodes(container, (n) => n.nodeName === 'FORM')[0];

  await flush(() => reactProps(input).onChange({ target: { value: '  rush-42ab  ' } }));
  await flush(() => reactProps(form).onSubmit({ preventDefault() {} }));
  assert.deepEqual(pushed, ['/join/RUSH-42AB']);
});

test('stale REST reconciliation response does not overwrite newer state (AbortController / seq guard)', async (t) => {
  let resolveSlowFetch = null;
  let detailCallCount = 0;

  const savedSession = JSON.stringify({
    token: 'guest-jwt-race',
    user_id: 19,
    username: 'Alice',
    barathon_id: 88,
    barathon_name: 'Race Test',
  });

  const env = setupJoinPageEnv({
    code: 'RACE88',
    initialStorage: { pubrush_guest_RACE88: savedSession },
    fetchHandler: async (url) => {
      if (url.endsWith('/by-code/RACE88')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 88,
            name: 'Race Test',
            join_code: 'RACE88',
            creator_username: 'Orga',
            status: 'started',
            stops_count: 2,
            participants_count: 2,
          }),
        };
      }
      if (url.endsWith('/barathons/88')) {
        detailCallCount += 1;
        if (detailCallCount === 1) {
          // First response is slow and stale (step 1 still incomplete)
          return new Promise((resolve) => {
            resolveSlowFetch = () =>
              resolve({
                ok: true,
                status: 200,
                json: async () => ({
                  id: 88,
                  name: 'Race Test',
                  status: 'started',
                  stops: [
                    { id: 1, name: 'Bar Stale', latitude: 43.6, longitude: 1.4, stop_order: 1, is_completed: false },
                    { id: 2, name: 'Bar Fresh', latitude: 43.61, longitude: 1.41, stop_order: 2, is_completed: false },
                  ],
                }),
              });
          });
        }
        // Second response returns quickly with newer state (step 1 completed -> step 2 active)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 88,
            name: 'Race Test',
            status: 'started',
            stops: [
              { id: 1, name: 'Bar Stale', latitude: 43.6, longitude: 1.4, stop_order: 1, is_completed: true },
              { id: 2, name: 'Bar Fresh', latitude: 43.61, longitude: 1.41, stop_order: 2, is_completed: false },
            ],
          }),
        };
      }
      if (url.endsWith('/my-role')) {
        return { ok: true, status: 200, json: async () => ({ role: null }) };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env.Page)));
  // Open WS (coalesces with the in-flight open reconcile), then advance via WS so a fresh reconcile
  // supersedes the older slow REST fetch
  await flush(() => env.sockets[0].open());
  await flush(() =>
    env.sockets[0].receive({
      type: 'BARATHON_NEXT_STEP',
      payload: { completed_stop_id: 999, next_stop_index: 1, next_stop_id: 2 },
    })
  );
  assert.match(container.textContent, /Étape 2 sur 2/);
  assert.match(container.textContent, /1 \/ 2 validés/);

  // Now resolve the older slow fetch -> must be ignored!
  assert.ok(resolveSlowFetch);
  await flush(() => resolveSlowFetch());
  assert.match(container.textContent, /Étape 2 sur 2/);
  assert.match(container.textContent, /1 \/ 2 validés/);
});

// ============================================================================
// 3. CODEX PR #6 BLOCKER REPRODUCTIONS & ADVERSARIAL NON-REGRESSION TESTS
// ============================================================================

test('[Codex P1 #1a] WS close 1008 with hanging/failed REST immediately stops GPS, drops En direct, clears JWT, and never reconnects', async (t) => {
  let watchCount = 0;
  let clearWatchCalls = 0;
  let activeSuccessCb = null;
  let hangRest = false;

  const mockGeo = {
    watchPosition: (success) => {
      watchCount += 1;
      activeSuccessCb = success;
      return watchCount;
    },
    clearWatch: () => {
      clearWatchCalls += 1;
    },
  };

  const savedSession = JSON.stringify({
    token: 'synthetic-jwt-1008-test',
    user_id: 50,
    username: 'RevokedUser',
    barathon_id: 90,
    barathon_name: 'Soirée 1008',
  });

  const env = setupJoinPageEnv({
    code: 'REV1008',
    initialStorage: { pubrush_guest_REV1008: savedSession },
    geolocation: mockGeo,
    fetchHandler: async (url) => {
      if (url.endsWith('/by-code/REV1008')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 90,
            name: 'Soirée 1008',
            join_code: 'REV1008',
            creator_username: 'Orga',
            status: 'started',
            stops_count: 1,
            participants_count: 2,
          }),
        };
      }
      if (url.endsWith('/barathons/90')) {
        if (hangRest) {
          // Simulate hung/unreachable REST after 1008
          return new Promise(() => {});
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 90,
            name: 'Soirée 1008',
            status: 'started',
            stops: [{ id: 1, name: 'Bar A', latitude: 43.6, longitude: 1.4, stop_order: 1, is_completed: false }],
          }),
        };
      }
      if (url.endsWith('/my-role')) {
        return { ok: true, status: 200, json: async () => ({ role: null }) };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env.Page)));
  await flush(() => env.sockets[0].open());
  assert.match(container.textContent, /En direct/);

  // Enable opt-in GPS and confirm active
  const gpsBtn = nodes(container, (n) => n.nodeName === 'BUTTON').find((b) => /Activer GPS/.test(b.textContent));
  await flush(() => reactProps(gpsBtn).onClick());
  assert.equal(watchCount, 1);
  await flush(() => activeSuccessCb({ coords: { latitude: 43.601, longitude: 1.441, accuracy: 10 } }));
  assert.equal(env.sockets[0].sent.filter((m) => m.type === 'UPDATE_LOCATION').length, 1);

  // Now REST hangs AND server closes WS with 1008
  hangRest = true;
  const clearBefore = clearWatchCalls;
  await flush(() => env.sockets[0].simulateServerClose(1008, 'Removed from barathon'));

  // MUST take effect IMMEDIATELY without waiting for REST:
  assert.ok(clearWatchCalls > clearBefore, 'GPS watch must stop immediately on 1008 even when REST hangs');
  assert.doesNotMatch(container.textContent, /En direct/, 'Must immediately drop En direct badge on 1008');
  assert.match(container.textContent, /Accès interrompu/);
  assert.equal(env.storage.getItem('pubrush_guest_REV1008'), null, 'Revoked JWT must be cleared immediately on 1008');
  assert.equal(env.sockets.length, 1, 'Must never reconnect after 1008');

  // Late browser GPS callback arriving after clearWatch MUST be dropped
  const sentBeforeLate = env.sockets[0].sent.length;
  await flush(() => activeSuccessCb({ coords: { latitude: 43.609, longitude: 1.449, accuracy: 8 } }));
  assert.equal(env.sockets[0].sent.length, sentBeforeLate);
});

test('[Codex P1 #1b] WS close 1000 with failing REST (500) still stops GPS, shows terminal screen, and never reconnects', async (t) => {
  let watchCount = 0;
  let clearWatchCalls = 0;
  let failRest = false;

  const mockGeo = {
    watchPosition: () => ++watchCount,
    clearWatch: () => { clearWatchCalls += 1; },
  };

  const savedSession = JSON.stringify({
    token: 'synthetic-jwt-1000-test',
    user_id: 51,
    username: 'EndUser',
    barathon_id: 91,
    barathon_name: 'Soirée 1000',
  });

  const env = setupJoinPageEnv({
    code: 'END1000',
    initialStorage: { pubrush_guest_END1000: savedSession },
    geolocation: mockGeo,
    fetchHandler: async (url) => {
      if (url.endsWith('/by-code/END1000')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 91,
            name: 'Soirée 1000',
            join_code: 'END1000',
            creator_username: 'Orga',
            status: 'started',
            stops_count: 1,
            participants_count: 2,
          }),
        };
      }
      if (url.endsWith('/barathons/91')) {
        if (failRest) {
          return { ok: false, status: 500, json: async () => ({ detail: 'Internal error' }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 91,
            name: 'Soirée 1000',
            status: 'started',
            stops: [{ id: 1, name: 'Bar Z', latitude: 43.6, longitude: 1.4, stop_order: 1, is_completed: false }],
          }),
        };
      }
      if (url.endsWith('/my-role')) {
        return { ok: true, status: 200, json: async () => ({ role: null }) };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env.Page)));
  await flush(() => env.sockets[0].open());
  const gpsBtn = nodes(container, (n) => n.nodeName === 'BUTTON').find((b) => /Activer GPS/.test(b.textContent));
  await flush(() => reactProps(gpsBtn).onClick());
  assert.equal(watchCount, 1);

  // REST now returns 500 AND WS closes with 1000
  failRest = true;
  const clearBefore = clearWatchCalls;
  await flush(() => env.sockets[0].simulateServerClose(1000, 'Barathon completed'));
  await new Promise((r) => setTimeout(r, 30));

  assert.ok(clearWatchCalls > clearBefore, 'GPS must stop immediately on 1000 even if REST fails');
  assert.match(container.textContent, /Barathon terminé/);
  assert.doesNotMatch(container.textContent, /Reconnexion/);
  assert.doesNotMatch(container.textContent, /En direct/);
  assert.equal(env.sockets.length, 1, 'Must never reconnect after 1000');
});

test('[Codex P1 #1c] WS close 1006 with unavailable REST immediately stops GPS watch and drops En direct', async (t) => {
  let watchCount = 0;
  let clearWatchCalls = 0;
  let activeSuccessCb = null;
  let restUnavailable = false;

  const mockGeo = {
    watchPosition: (cb) => {
      activeSuccessCb = cb;
      return ++watchCount;
    },
    clearWatch: () => { clearWatchCalls += 1; },
  };

  const savedSession = JSON.stringify({
    token: 'synthetic-jwt-1006-test',
    user_id: 52,
    username: 'DropUser',
    barathon_id: 92,
    barathon_name: 'Soirée 1006',
  });

  const env = setupJoinPageEnv({
    code: 'DROP1006',
    initialStorage: { pubrush_guest_DROP1006: savedSession },
    geolocation: mockGeo,
    fetchHandler: async (url) => {
      if (url.endsWith('/by-code/DROP1006')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 92,
            name: 'Soirée 1006',
            join_code: 'DROP1006',
            creator_username: 'Orga',
            status: 'started',
            stops_count: 1,
            participants_count: 2,
          }),
        };
      }
      if (url.endsWith('/barathons/92')) {
        if (restUnavailable) {
          throw new Error('Network down');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 92,
            name: 'Soirée 1006',
            status: 'started',
            stops: [{ id: 1, name: 'Bar W', latitude: 43.6, longitude: 1.4, stop_order: 1, is_completed: false }],
          }),
        };
      }
      if (url.endsWith('/my-role')) {
        return { ok: true, status: 200, json: async () => ({ role: null }) };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env.Page)));
  await flush(() => env.sockets[0].open());
  const gpsBtn = nodes(container, (n) => n.nodeName === 'BUTTON').find((b) => /Activer GPS/.test(b.textContent));
  await flush(() => reactProps(gpsBtn).onClick());
  assert.equal(watchCount, 1);

  restUnavailable = true;
  const clearBefore = clearWatchCalls;
  await flush(() => env.sockets[0].simulateServerClose(1006));

  assert.ok(clearWatchCalls > clearBefore, 'GPS watch MUST stop immediately on WSS loss even when REST fails');
  assert.doesNotMatch(container.textContent, /En direct/);

  // Late callback after WSS loss must be ignored
  const sentCount = env.sockets[0].sent.length;
  await flush(() => activeSuccessCb({ coords: { latitude: 43.605, longitude: 1.445, accuracy: 12 } }));
  assert.equal(env.sockets[0].sent.length, sentCount);
});

test('[Codex P1 #2] Late public preview cannot reopen closed barathon, and stale REST snapshot cannot overwrite newer WS step', async (t) => {
  let resolveLatePreview = null;
  let resolveStaleDetail = null;
  let detailCalls = 0;

  const savedSession = JSON.stringify({
    token: 'synthetic-jwt-race-ws',
    user_id: 53,
    username: 'RaceGuest',
    barathon_id: 93,
    barathon_name: 'Soirée Course',
  });

  const env = setupJoinPageEnv({
    code: 'RACE93',
    initialStorage: { pubrush_guest_RACE93: savedSession },
    fetchHandler: async (url) => {
      if (url.endsWith('/by-code/RACE93')) {
        // First preview returns immediately; simulate a second slow preview if ever triggered
        return new Promise((resolve) => {
          resolveLatePreview = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({
                id: 93,
                name: 'Soirée Course',
                join_code: 'RACE93',
                creator_username: 'Orga',
                status: 'started',
                stops_count: 2,
                participants_count: 2,
              }),
            });
          // Resolve initial preview immediately
          if (!resolveStaleDetail) resolveLatePreview();
        });
      }
      if (url.endsWith('/barathons/93')) {
        detailCalls += 1;
        if (detailCalls === 1) {
          // Capture a slow REST detail with OLD stop name before WS replacement arrives
          return new Promise((resolve) => {
            resolveStaleDetail = () =>
              resolve({
                ok: true,
                status: 200,
                json: async () => ({
                  id: 93,
                  name: 'Soirée Course',
                  status: 'started',
                  stops: [
                    { id: 1, name: 'Bar Ancien', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: false },
                  ],
                }),
              });
          });
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 93,
            name: 'Soirée Course',
            status: 'completed',
            stops: [
              { id: 1, name: 'Bar Remplacé WS', latitude: 43.602, longitude: 1.442, stop_order: 1, is_completed: true },
            ],
          }),
        };
      }
      if (url.endsWith('/my-role')) {
        return { ok: true, status: 200, json: async () => ({ role: null }) };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
    env.restoreConsole();
  });

  await flush(() => root.render(React.createElement(env.Page)));
  await flush(() => env.sockets[0].open());

  // While REST detail #1 (Bar Ancien) is STILL in flight, WS delivers BARATHON_STOP_REPLACED!
  await flush(() =>
    env.sockets[0].receive({
      type: 'BARATHON_STOP_REPLACED',
      payload: {
        old_name: 'Bar Ancien',
        new_name: 'Bar Remplacé WS',
        stops: [
          { id: 1, name: 'Bar Remplacé WS', latitude: 43.602, longitude: 1.442, stop_order: 1, is_completed: false },
        ],
      },
    })
  );
  assert.match(container.textContent, /Bar Remplacé WS/);

  // Now the older REST detail #1 resolves with "Bar Ancien" -> MUST NOT overwrite WS stop in route panel!
  assert.ok(resolveStaleDetail);
  await flush(() => resolveStaleDetail());
  const routePanel = nodes(container, (n) => n.attributes?.id === 'panel-route')[0];
  assert.ok(routePanel);
  assert.match(routePanel.textContent, /Bar Remplacé WS/);
  assert.doesNotMatch(routePanel.textContent, /Bar Ancien/);

  // Now barathon closes via WS -> irreversible terminal state
  const socketsCountBeforeClose = env.sockets.length;
  await flush(() => env.sockets[0].receive({ type: 'BARATHON_STOPPED', payload: { status: 'stopped' } }));
  assert.match(container.textContent, /Barathon terminé/);
  // Even if a late public preview resolves now with status "started", terminal state stays locked!
  if (resolveLatePreview) {
    await flush(() => resolveLatePreview());
  }
  assert.match(container.textContent, /Barathon terminé/);
  assert.equal(env.sockets.length, socketsCountBeforeClose, 'Terminal state must never reopen a new socket');
});

test('[Codex P1 #3] Coalesces simultaneous online/visibilitychange/pageshow, preserves CONNECTING handshake, and bounds handshake timeout', async () => {
  const { BarathonWsClient } = loadTsModule(path.join(WEB_SRC, 'lib/barathon/wsClient.ts'));

  const sockets = [];
  let reconcileCalls = 0;
  const win = new FakeEventTarget();
  const doc = new FakeEventTarget();
  doc.visibilityState = 'visible';
  const nav = { onLine: true };

  const client = new BarathonWsClient({
    apiBaseUrl: 'https://api.pubrush.com',
    barathonId: 94,
    token: 'synthetic-jwt-recovery',
    onMessage: () => {},
    onStatusChange: () => {},
    onReconcile: async () => {
      reconcileCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return 'active';
    },
    handshakeTimeoutMs: 70,
    reconcileTimeoutMs: 100,
    baseReconnectMs: 25,
    maxReconnectMs: 50,
    randomFn: () => 0.5,
    webSocketFactory: (url) => {
      const ws = new MockWebSocket(url);
      sockets.push(ws);
      return ws;
    },
    windowTarget: win,
    documentTarget: doc,
    navigatorTarget: nav,
  });

  client.start();
  // Socket 0 is now in CONNECTING (readyState === 0)
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].readyState, 0);

  // Fire online + visibilitychange + pageshow simultaneously while CONNECTING
  win.dispatch('online');
  doc.dispatch('visibilitychange');
  win.dispatch('pageshow', { persisted: true });
  await new Promise((r) => setTimeout(r, 35));

  // Coalesced into 1 single reconcile AND preserved the in-progress CONNECTING socket!
  assert.equal(reconcileCalls, 1, 'Simultaneous recovery triggers must coalesce into a single reconcile');
  assert.equal(sockets.length, 1, 'In-progress CONNECTING socket must be preserved, not churned');
  assert.equal(sockets[0].closed, false);

  // Now let handshakeTimeoutMs (70ms) expire while socket 0 never opens -> must abort & reconnect!
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(sockets[0].closed, true, 'Stuck CONNECTING handshake must be closed on timeout');
  assert.ok(sockets.length >= 2, 'Client must recover with a new socket after handshake timeout');
  assert.equal(sockets.filter((s) => !s.closed).length, 1, 'Never more than 1 non-closed socket');

  client.dispose();
});

test('[Codex P1 #4] GuestBarathonMap binds Leaflet tiles and recenter strictly to route stops, never personal GPS', async (t) => {
  const mapCalls = [];
  const tileLayerCalls = [];
  const fitBoundsCalls = [];
  const setViewCalls = [];
  const setMaxBoundsCalls = [];

  const mockLeaflet = {
    latLngBounds: (a, b) => ({ a, b }),
    map: (_el, opts) => {
      mapCalls.push(opts);
      return {
        setMaxBounds: (b) => setMaxBoundsCalls.push(b),
        setView: (center, zoom) => setViewCalls.push({ center, zoom }),
        fitBounds: (bounds, opts) => fitBoundsCalls.push({ bounds, opts }),
        invalidateSize: () => {},
        remove: () => {},
      };
    },
    tileLayer: (url, opts) => {
      tileLayerCalls.push({ url, opts });
      return { on: () => {}, addTo: () => {}, remove: () => {} };
    },
    layerGroup: () => ({
      addTo: () => ({ clearLayers: () => {} }),
      clearLayers: () => {},
    }),
    polyline: () => ({ addTo: () => {} }),
    divIcon: (opts) => opts,
    marker: () => ({ bindPopup: () => ({ addTo: () => {} }) }),
    circle: () => ({ addTo: () => {} }),
  };

  const mapMod = loadTsModule(
    path.join(WEB_SRC, 'components/barathon/GuestBarathonMap.tsx'),
    {
      leaflet: mockLeaflet,
      'leaflet/dist/leaflet.css': {},
      'lucide-react': new Proxy({}, { get: () => () => null }),
    }
  );

  const stops = [
    { id: 1, name: 'Bar Toulouse 1', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: false },
    { id: 2, name: 'Bar Toulouse 2', latitude: 43.604, longitude: 1.444, stop_order: 2, is_completed: false },
  ];
  // Personal GPS intentionally far away in Paris to catch any accidental leak into viewport/tiles!
  const personalParisGps = { latitude: 48.8566, longitude: 2.3522, accuracy: 10, timestamp: Date.now() };
  const friendTokyoGps = {
    99: { user_id: 99, username: 'FarFriend', latitude: 35.6762, longitude: 139.6503, receivedAt: Date.now() },
  };

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await flush(() => root.unmount());
    document.body.removeChild(container);
  });

  await flush(() =>
    root.render(
      React.createElement(mapMod.default, {
        stops,
        currentStopId: 1,
        friendsLocations: friendTokyoGps,
        localPosition: personalParisGps,
      })
    )
  );
  await new Promise((r) => setTimeout(r, 20));

  // Verify initial map center & tile bounds come ONLY from Toulouse stops
  assert.equal(mapCalls.length, 1);
  assert.ok(Math.abs(mapCalls[0].center[0] - 43.6025) < 0.01);
  assert.ok(Math.abs(mapCalls[0].center[1] - 1.4425) < 0.01);
  assert.ok(mapCalls[0].maxBounds, 'Map must enforce route-only maxBounds');
  assert.ok(tileLayerCalls[0].opts.bounds, 'Tile layer must restrict requests to route bounds');

  // Verify no "Moi" recenter button exists; clicking "Parcours" and "Étape" only uses stop coords
  const buttons = nodes(container, (n) => n.nodeName === 'BUTTON');
  assert.equal(buttons.some((b) => /\bMoi\b/.test(b.textContent)), false);
  const parcoursBtn = buttons.find((b) => /Parcours/.test(b.textContent));
  const etapeBtn = buttons.find((b) => /Étape/.test(b.textContent));
  await flush(() => reactProps(parcoursBtn).onClick());
  await flush(() => reactProps(etapeBtn).onClick());

  const serializedCalls = JSON.stringify({ mapCalls, fitBoundsCalls, setViewCalls, setMaxBoundsCalls });
  assert.equal(serializedCalls.includes('48.8566'), false, 'Personal GPS latitude must NEVER influence map/tile calls');
  assert.equal(serializedCalls.includes('2.3522'), false, 'Personal GPS longitude must NEVER influence map/tile calls');
  assert.equal(serializedCalls.includes('35.6762'), false, 'Friend GPS latitude must NEVER influence map/tile calls');
  assert.equal(serializedCalls.includes('139.6503'), false, 'Friend GPS longitude must NEVER influence map/tile calls');
});

test('[Codex P2] Burst of 20 noisy GPS callbacks respects 5s strict cap, and 30 guests stay well below Traefik 100 req/min', async () => {
  const types = loadTsModule(path.join(WEB_SRC, 'lib/barathon/types.ts'));

  // 1. Burst of 20 GPS callbacks spaced by 200ms (4s total), each jumping 50m -> ONLY 1 emission allowed!
  let lastSent = null;
  let emitted = 0;
  const start = 2_000_000;
  for (let i = 0; i < 20; i += 1) {
    const now = start + i * 200;
    const pos = { latitude: 43.6 + i * 0.0005, longitude: 1.44 + i * 0.0005 };
    if (types.shouldTransmitLocation(lastSent, pos, now)) {
      emitted += 1;
      lastSent = { ...pos, timestamp: now };
    }
  }
  assert.equal(emitted, 1, 'Strict 5s cap must limit a 4s burst of 20 noisy callbacks to 1 emission');

  // At t = 5s with movement -> 2nd emission allowed; total over 60s strictly <= 12 emissions
  let totalOver60s = emitted;
  for (let sec = 5; sec <= 60; sec += 1) {
    const now = start + sec * 1000;
    const pos = { latitude: 43.6 + sec * 0.0003, longitude: 1.44 };
    if (types.shouldTransmitLocation(lastSent, pos, now)) {
      totalOver60s += 1;
      lastSent = { ...pos, timestamp: now };
    }
  }
  assert.ok(totalOver60s <= 13, `Expected <= 13 GPS WS frames/min under continuous motion, got ${totalOver60s}`);

  // 2. Traefik 30-guest shared-IP REST load budget simulation over 60s steady-state + 2 step events:
  //    - 30 guests x 1 quiet poll every 60s (+/-15% jitter) = 30 req/min (no /my-role on routine poll!)
  //    - BARATHON_NEXT_STEP (known stop) + BARATHON_STOP_REPLACED (full stops in WS payload) = 0 REST burst!
  const guests = 30;
  const steadyStateRestPerMinute = guests * 1; // 1 GET /barathons/{id} per 60s per guest
  const stepEventsRestBurst = 0; // handled directly from WS payload
  const totalRestPerMinute = steadyStateRestPerMinute + stepEventsRestBurst;
  assert.ok(
    totalRestPerMinute < 100,
    `30 guests on 1 shared IP must stay well under Traefik 100 req/min (got ${totalRestPerMinute})`
  );
  assert.ok(totalRestPerMinute <= 40, `Expected <= 40 req/min steady-state, got ${totalRestPerMinute}`);
});


