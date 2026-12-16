const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { React, createRoot, document, flush, button: findButton } = require('./helpers/photoMysteryHarness.cjs');

const filename = path.resolve(__dirname, '../src/app/join/[code].tsx');

function load(mocks, file = filename) {
  const moduleUnderTest = new Module(file, module);
  moduleUnderTest.paths = module.paths;
  moduleUnderTest.require = name => Object.hasOwn(mocks, name) ? mocks[name] : require(name);
  moduleUnderTest._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, file);
  return moduleUnderTest.exports;
}

test('registered admission retries the stored key and discards an approval after a different code is opened', async () => {
  const storage = new Map();
  const navigations = [];
  const requests = [];
  let code = 'RUSH-FIRST';
  let resumed;
  let listening;
  let postCount = 0;
  let completeDetails;
  const detail = new Promise(resolve => { completeDetails = resolve; });
  const button = ({ label, action, disabled }) => React.createElement('button', { onClick: action, disabled }, label);
  const view = ({ children }) => React.createElement('div', null, children);
  const Screen = load({
    react: React,
    'react-native': {
      AppState: { currentState: 'active', addEventListener: (_, listener) => { resumed = listener; return { remove() {} }; } },
      Linking: { openURL() {} }, ScrollView: view, Text: view, TextInput: () => null, StyleSheet: { create: x => x },
    },
    'expo-router': {
      router: { replace: (...args) => navigations.push(args) },
      useLocalSearchParams: () => ({ code }),
      useFocusEffect: callback => React.useEffect(callback, [callback]),
    },
    'expo-crypto': { getRandomBytesAsync: async length => new Uint8Array(length).fill(77) },
    'expo-secure-store': {
      getItemAsync: async key => storage.get(key) ?? null,
      setItemAsync: async (key, value) => storage.set(key, value),
      deleteItemAsync: async key => storage.delete(key),
    },
    '../../lib/authStorage': {
      getAccessToken: async () => 'registered-session',
      getCurrentUserId: async () => 42,
      saveSession: async () => { throw Error('Registered session was replaced'); },
      subscribeToAuthChanges: () => () => {},
    },
    '../../lib/api': { API_BASE_URL: 'https://api.example.test' },
    '../../features/active_barathon/services/webSocket.service': {
      subscribeUserSocket: callback => { listening = callback; return () => {}; },
    },
    '../../features/admissions/AdmissionControls': { AdmissionButton: button },
    '../../features/admissions/api': {
      AdmissionError: Error,
      admissionApi: async (route, token, signal, data, method, key) => {
        requests.push({ route, key });
        if (route === '/invitations/lookup') return { mode: 'manual_approval' };
        if (route === '/admissions') {
          assert.equal(JSON.parse(storage.get('pubrush.admission.42.RUSH-FIRST')).key, key);
          assert.equal(data.join_code, 'RUSH-FIRST');
          if (++postCount === 1) throw Error('lost response');
          return { status: 'pending', id: 'first' };
        }
        if (route === '/admissions/first') return { status: 'approved', id: 'first', barathon_id: 7 };
        if (route === '/7') return detail;
        throw Error('Unexpected request');
      },
    },
  }).default;
  const node = document.createElement('div');
  document.body.appendChild(node);
  const root = createRoot(node);
  const press = async label => {
    const handler = findButton(node, label);
    await flush(() => handler());
  };
  try {
    await flush(() => root.render(React.createElement(Screen)));
    await press('Demander à rejoindre');
    await press('Actualiser');
    assert.match(node.textContent, /Demande en attente/);
    const submissions = requests.filter(r => r.route === '/admissions');
    assert.equal(submissions.length, 2);
    assert.equal(submissions[0].key, submissions[1].key);
    assert.match(submissions[0].key, /^[\w-]{43}$/);
    assert.deepEqual(navigations, []);

    await flush(() => listening({ type: 'ADMISSION_STATUS_CHANGED', request_id: 'first' }));
    assert(requests.some(r => r.route === '/7'));
    code = 'RUSH-SECOND';
    await flush(() => root.render(React.createElement(Screen)));
    await flush(() => completeDetails({ id: 7, status: 'started' }));
    assert.deepEqual(navigations, []);
    assert.match(node.textContent, /Demander à rejoindre/);
    await flush(() => resumed('active'));
    assert.equal(requests.filter(r => r.route === '/invitations/lookup').length, 3);
  } finally {
    await flush(() => root.unmount());
    document.body.removeChild(node);
  }
});


test('revocation removes the cached barathon even if a save was already in flight', async () => {
  let finishWrite;
  let cached = null;
  const waiting = new Promise(resolve => { finishWrite = resolve; });
  let first = true;
  const file = path.resolve(__dirname, '../src/features/active_barathon/services/offlineSync.service.ts');
  const storage = load({
    'expo-secure-store': {
      async setItemAsync(_, value) {
        if (first) {
          first = false;
          await waiting;
        }
        cached = value;
      },
      getItemAsync: async () => cached,
      deleteItemAsync: async () => { cached = null; },
    },
    './activeBarathon.service': {},
  }, file);
  const oldWrite = storage.saveCachedBarathon({ id: 33 });
  const revoked = storage.clearCachedBarathon(33);
  finishWrite();
  await Promise.all([oldWrite, revoked]);
  assert.equal(await storage.getCachedBarathon(), null);

  await storage.saveCachedBarathon({ id: 34 });
  await storage.clearCachedBarathon(33);
  assert.equal((await storage.getCachedBarathon()).id, 34);
});
