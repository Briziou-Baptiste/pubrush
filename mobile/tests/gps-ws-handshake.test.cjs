const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const WS_SERVICE_PATH = path.resolve(
  __dirname,
  '../src/features/active_barathon/services/webSocket.service.ts'
);
const ACTIVE_SCREEN_PATH = path.resolve(
  __dirname,
  '../src/features/active_barathon/screens/ActiveBarathonScreen.tsx'
);

function loadWebSocketServiceWithMockSocket() {
  const sentFrames = [];
  const sockets = [];

  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      sockets.push(this);
    }

    send(data) {
      if (this.readyState !== MockWebSocket.OPEN) {
        throw new Error('Socket is not open');
      }
      sentFrames.push(data);
    }

    close() {
      this.readyState = MockWebSocket.CLOSED;
    }

    simulateOpen() {
      this.readyState = MockWebSocket.OPEN;
      this.onopen?.();
    }
  }

  const prevWs = global.WebSocket;
  global.WebSocket = MockWebSocket;

  const mod = new Module(WS_SERVICE_PATH, module);
  mod.paths = module.paths;
  mod.require = (name) => {
    if (name === './photoMysteryEvents') {
      return { emitPhotoMysteryEvent: () => {} };
    }
    if (name === '../types/webSocker.types') {
      return {};
    }
    return require(name);
  };
  const source = fs.readFileSync(WS_SERVICE_PATH, 'utf8');
  mod._compile(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText,
    WS_SERVICE_PATH
  );

  return {
    wsService: mod.exports,
    sockets,
    sentFrames,
    restore: () => {
      global.WebSocket = prevWs;
    },
  };
}

test('sendBarathonLocation returns false while CONNECTING/CLOSED and true when OPEN', (t) => {
  const env = loadWebSocketServiceWithMockSocket();
  t.after(() => {
    env.wsService.disconnectBarathonSocket();
    env.restore();
  });

  // Before any socket is connected
  assert.equal(env.wsService.sendBarathonLocation(43.6045, 1.444), false);

  env.wsService.connectBarathonSocket({
    apiBaseUrl: 'https://staging.example.test/api-proxy',
    token: 'test-token',
    barathonId: 1,
    onMessage: () => {},
  });

  // While CONNECTING (readyState === 0), sendBarathonLocation must return false (must NOT pretend it sent)
  assert.equal(env.sockets.length, 1);
  assert.equal(env.wsService.sendBarathonLocation(43.6045, 1.444), false);
  assert.equal(env.sentFrames.length, 0);

  // Once OPEN (readyState === 1), sendBarathonLocation transmits and returns true
  env.sockets[0].simulateOpen();
  assert.equal(env.wsService.sendBarathonLocation(43.6045, 1.444), true);
  assert.equal(env.sentFrames.length, 1);
  assert.deepEqual(JSON.parse(env.sentFrames[0]), {
    type: 'UPDATE_LOCATION',
    latitude: 43.6045,
    longitude: 1.444,
  });
});

test('ActiveBarathonScreen gates GPS emission on barathonWsConnected and checks sendBarathonLocation result', () => {
  const src = fs.readFileSync(ACTIVE_SCREEN_PATH, 'utf8');
  assert.match(
    src,
    /const\s+\[\s*barathonWsConnected\s*,\s*setBarathonWsConnected\s*\]\s*=\s*useState\(false\)/,
    'ActiveBarathonScreen must track barathonWsConnected state'
  );
  assert.match(
    src,
    /if\s*\(\s*!loc\s*\|\|\s*!barathon\?\.id\s*\|\|\s*isSousSolMode\s*\|\|\s*!barathonWsConnected\s*\)\s*return/,
    'GPS broadcast effect must wait until barathonWsConnected is true'
  );
  assert.match(
    src,
    /const\s+sent\s*=\s*sendBarathonLocation\(\s*loc\.latitude\s*,\s*loc\.longitude\s*\)\s*;[\s\S]*?if\s*\(\s*sent\s*\)/,
    'lastLocationSentRef must only update when sendBarathonLocation returns true'
  );
});
