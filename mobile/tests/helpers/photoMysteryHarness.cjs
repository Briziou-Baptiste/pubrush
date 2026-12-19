// Real React/ReactDOM renderer; only the native host views and external IO are mocked.
// A small in-memory DOM keeps these tests local without adding a native/test dependency.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const { createReactDomHarness } = require('./reactDomHarness.cjs');
const { React, createRoot, document, flush, nodes } = createReactDomHarness(require);
const src = path.resolve(__dirname, '../../src');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function props(node) { return node[Object.keys(node).find(key => key.startsWith('__reactProps$'))]; }
function button(container, text) {
  const node = nodes(container, node => node.nodeName === 'BUTTON' && node.textContent === text)[0];
  if (!node) throw new Error(`Button not rendered: ${text}\n${container.textContent}`);
  return props(node).onClick;
}

function createHarness() {
  const cache = new Map(), appListeners = new Set(), alerts = [];
  const api = { getCalls: [], postCalls: [], fetch: async () => snapshot(),
    post: async () => item('A', 2), headers: async () => ({}) };
  const native = { StyleSheet: { create: value => value }, Platform: { OS: 'ios' },
    Alert: { alert: (...args) => alerts.push(args) },
    AppState: { addEventListener(_, listener) {
      appListeners.add(listener); return { remove() { appListeners.delete(listener); } };
    } } };
  for (const name of ['ActivityIndicator', 'KeyboardAvoidingView', 'Modal', 'SafeAreaView',
    'ScrollView', 'Text', 'TextInput', 'TouchableOpacity', 'View']) {
    native[name] = function Host({ children, onPress, disabled }) {
      return React.createElement(name === 'TouchableOpacity' ? 'button' : 'div',
        { 'data-rn': name, disabled, onClick: onPress }, children);
    };
  }
  const service = {
    fetchPhotoMysteryState(id) { api.getCalls.push(id); return api.fetch(id); },
    submitPhotoAnswer(...args) { api.postCalls.push(args); return api.post(...args); },
    getAuthHeadersForPhoto: () => api.headers(), getPhotoMediaUrl: (id, challenge) => `/synthetic/${id}/${challenge}`,
    createPhotoChallengeDraft: (...args) => api.create(...args),
    cancelPhotoChallenge: (...args) => api.cancel(...args),
    publishPhotoChallenge: (...args) => api.publish(...args),
  };
  const mocks = { 'react-native': native,
    'expo-image': { Image: p => React.createElement('div', { 'data-rn': 'Image', 'data-uri': p.source?.uri }) },
    '@expo/vector-icons': { Ionicons: () => null },
    'expo-web-browser': { openBrowserAsync: async () => {} },
    'expo-clipboard': { setStringAsync: async () => true } };
  function load(relativePath) {
    const file = path.resolve(src, relativePath);
    if (cache.has(file)) return cache.get(file).exports;
    const mod = new Module(file, module); mod.paths = module.paths; cache.set(file, mod);
    mod.require = name => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.endsWith('/navigation.styles')) return { navigationControlStyles: { close: {} } };
      if (name.endsWith('/photoMysteryService')) return service;
      if (name.startsWith('.')) {
        const base = path.resolve(path.dirname(file), name);
        for (const ext of ['.ts', '.tsx', '']) {
          if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return load(base + ext);
        }
      }
      return require(name);
    };
    mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText, file);
    return mod.exports;
  }
  const Modal = load('features/active_barathon/components/PhotoMysteryModal.tsx').default;
  const events = load('features/active_barathon/services/photoMysteryEvents.ts');
  async function mount(overrides = {}) {
    const container = document.createElement('div'); document.body.appendChild(container);
    const root = createRoot(container);
    let current = { visible: true, barathonId: 10, onClose() {}, ...overrides };
    await flush(() => root.render(React.createElement(Modal, current)));
    return { container, get props() { return current; },
      async update(overrides) {
        current = { ...current, ...overrides };
        await flush(() => root.render(React.createElement(Modal, current)));
      },
      async unmount() { await flush(() => root.unmount()); document.body.removeChild(container); },
    };
  }
  return { api, appListeners, alerts, Modal, events, load, mount };
}

function item(id = 'A', version = 2, state = 'published', overrides = {}) {
  return { id, version, state, question: `QUESTION-${id}`, options: ['ANSWER-A', 'ANSWER-B'],
    correct_index: state === 'closed' ? 0 : null, expires_at: '2026-10-28T09:03:00Z',
    my_submission: null, can_answer: state === 'published', photo_available: true,
    results: state === 'closed' ? { closed_at: '2026-10-28T09:00:03Z', reason: 'all_handled',
      expected_count: 3, correct_count: 2, incorrect_count: 1, passed_count: 0,
      creator_dare: false, my_dare_assigned: false } : null, ...overrides };
}
function snapshot(items = [], overrides = {}) {
  return { server_time: '2026-10-28T09:00:05Z', enabled: true,
    can_create: !items.some(i => i.state === 'published' || i.state === 'draft'),
    pending_count: items.filter(i => i.can_answer).length, unseen_results_count: 0, items, ...overrides };
}
module.exports = { React, createRoot, document, createHarness, deferred, flush, nodes, button, item, snapshot };
