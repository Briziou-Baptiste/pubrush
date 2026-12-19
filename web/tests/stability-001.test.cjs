const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const webRoot = path.resolve(__dirname, '..');

function loadTs(relativePath, mocks = {}) {
  const fullPath = path.resolve(webRoot, relativePath);
  const mod = new Module(fullPath, module);
  mod.paths = module.paths;
  mod.require = (name) => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (name.startsWith('@/')) {
      const mapped = path.resolve(webRoot, 'src', name.slice(2));
      const found = ['.ts', '.tsx'].find((ext) => fs.existsSync(mapped + ext));
      if (found) return loadTs(path.relative(webRoot, mapped + found), mocks);
    }
    if (name.startsWith('.')) {
      const mapped = path.resolve(path.dirname(fullPath), name);
      const found = ['.ts', '.tsx'].find((ext) => fs.existsSync(mapped + ext));
      if (found) return loadTs(path.relative(webRoot, mapped + found), mocks);
    }
    return require(name);
  };
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  mod._compile(transpiled, fullPath);
  return mod.exports;
}

test('STABILITY-001: admissionSocket cleanup while CONNECTING defers close until OPEN and preserves 1008 revocation', async () => {
  const sockets = [];
  class FakeWebSocket {
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.readyState = FakeWebSocket.CONNECTING;
      this.closedWith = [];
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      sockets.push(this);
    }
    send() {}
    close(code) {
      this.closedWith.push(code);
      this.readyState = FakeWebSocket.CLOSED;
    }
  }
  FakeWebSocket.CONNECTING = 0;
  FakeWebSocket.OPEN = 1;
  FakeWebSocket.CLOSING = 2;
  FakeWebSocket.CLOSED = 3;

  const docListeners = new Map();
  const winListeners = new Map();
  const origWebSocket = global.WebSocket;
  const origDocument = global.document;
  const origWindow = global.window;

  global.WebSocket = FakeWebSocket;
  global.document = {
    hidden: false,
    addEventListener: (t, fn) => docListeners.set(t, fn),
    removeEventListener: (t) => docListeners.delete(t),
  };
  global.window = {
    addEventListener: (t, fn) => winListeners.set(t, fn),
    removeEventListener: (t) => winListeners.delete(t),
  };

  try {
    const { listenForAdmissions } = loadTs('src/lib/barathon/admissionSocket.ts', {
      '../webSession': { WebApiError: class WebApiError extends Error { constructor(status) { super(); this.status = status; } } },
    });

    const stop = listenForAdmissions({
      target: async () => ({ url: 'wss://pubrush.com/api/ws/me', protocols: ['pubrush.v1', 'ticket.abc'] }),
      onSignal: () => {},
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(sockets.length, 1);
    const first = sockets[0];
    assert.equal(first.readyState, FakeWebSocket.CONNECTING);
    assert.equal(typeof first.onerror, 'function');

    // Cleanup while still CONNECTING must NOT synchronously call close()
    stop();
    assert.deepEqual(first.closedWith, []);
    // Once handshake completes, deferred onopen closes cleanly with 1000
    first.readyState = FakeWebSocket.OPEN;
    first.onopen();
    assert.deepEqual(first.closedWith, [1000]);

    // Verify 1008 still triggers onSessionLost
    let sessionLost = 0;
    const stop2 = listenForAdmissions({
      target: async () => ({ url: 'wss://pubrush.com/api/ws/me', protocols: ['pubrush.v1', 'ticket.def'] }),
      onSessionLost: () => { sessionLost += 1; },
      onSignal: () => {},
    });
    await new Promise((r) => setImmediate(r));
    const second = sockets[1];
    second.readyState = FakeWebSocket.OPEN;
    second.onopen();
    second.onclose({ code: 1008 });
    assert.equal(sessionLost, 1);
    stop2();
  } finally {
    global.WebSocket = origWebSocket;
    global.document = origDocument;
    global.window = origWindow;
  }
});

test('STABILITY-001: Brand supports custom href and MemberSpace routes logo click to public landing while Accueil remains /app', () => {
  const brandSrc = fs.readFileSync(path.resolve(webRoot, 'src/components/Brand.tsx'), 'utf8');
  const memberSpaceSrc = fs.readFileSync(path.resolve(webRoot, 'src/components/MemberSpace.tsx'), 'utf8');
  const landingSrc = fs.readFileSync(path.resolve(webRoot, 'src/app/page.tsx'), 'utf8');

  assert.match(brandSrc, /href\s*=\s*"\/"/);
  assert.match(brandSrc, /brandHref\s*=\s*"\/"/);
  assert.match(memberSpaceSrc, /<Header>/);
  assert.match(memberSpaceSrc, /href: "\/app", label: "Accueil"/);
  assert.match(landingSrc, /readWebSession\(/);
  assert.match(landingSrc, /!session\.user\.is_guest/);
  assert.match(landingSrc, /href="\/app"/);
  assert.match(landingSrc, /href="\/admin"/);
});
