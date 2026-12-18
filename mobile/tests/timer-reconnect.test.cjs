const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { React, createRoot, document, deferred, flush } = require('./helpers/photoMysteryHarness.cjs');

const sourceRoot = path.resolve(__dirname, '../src/features/active_barathon');

function loadSource(relativePath, requires) {
  const file = path.resolve(sourceRoot, relativePath);
  const mod = new Module(file, module);
  mod.paths = module.paths;
  mod.require = name => Object.hasOwn(requires, name) ? requires[name] : require(name);
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, file);
  return mod.exports;
}

test('the mobile screen resumes the server timer after lock and rejects a late response from before reconnection', async t => {
  let mono = 2000;
  let wall = 2_500_000;
  let server = 50_180_000;
  let reads = 0;
  let firstRead;
  let sockets;
  let header;
  const appListeners = new Set();
  const appState = {
    currentState: 'active',
    addEventListener(_, cb) {
      appListeners.add(cb);
      return { remove() { appListeners.delete(cb); } };
    },
  };
  const foregroundChanged = state => {
    appState.currentState = state;
    for (const listener of appListeners) listener(state);
  };
  t.mock.method(Date, 'now', () => wall);
  t.mock.method(performance, 'now', () => mono);
  const time = loadSource('utils/activeBarathon.timer.ts', {});
  const navigation = { getState: () => ({ index: 0 }) };
  const nil = () => null;
  const View = ({ children }) => React.createElement('div', null, children);
  const timer = (stop_id, fields = {}) => ({
    stop_id, version: 1, started_at_ms: 50_000_000, deadline_at_ms: 50_600_000,
    paused_at_ms: null, server_now_ms: server, duration_seconds: 600, ...fields,
  });
  const stops = [
    { id: 2, name: 'Bar A', latitude: 1, longitude: 1, is_completed: false },
    { id: 3, name: 'Bar B', latitude: 0, longitude: 0, is_completed: false },
  ];
  let data = { id: 30, name: 'Soirée', status: 'started', stops, stop_timer: timer(2) };
  const tracking = loadSource('hooks/useActiveBarathonTracking.ts', {
    react: React,
    'react-native': { AppState: appState },
    'expo-location': {
      Accuracy: { High: 1 },
      requestForegroundPermissionsAsync: async () => ({ granted: false }),
      getCurrentPositionAsync: async () => ({ coords: { latitude: 7, longitude: 7 } }),
    },
    '../utils/activeBarathon.distance': { getDistanceMeters: () => 1000 },
    '../utils/activeBarathon.timer': time,
    '../services/activeBarathonNotifications.service': {
      cancelStopNotifications: async () => {},
      ensureNotificationPermissions: async () => {},
      scheduleFiveMinutesLeftNotification: async () => null,
      scheduleOvertimeNotification: async () => null,
    },
    '../services/activeBarathonNavigation.service': { openWalkingDirectionsInGoogleMaps: async () => {} },
  });
  const Screen = loadSource('screens/ActiveBarathonScreen.tsx', {
    react: React,
    'react-native': {
      AppState: appState, Alert: { alert() {} }, useWindowDimensions: () => ({ height: 900 }),
      ActivityIndicator: nil, View, Text: 'span', Modal: nil, TextInput: nil,
      TouchableOpacity: nil, ScrollView: View,
    },
    'react-native-safe-area-context': {
      SafeAreaView: 'div', useSafeAreaInsets: () => ({ top: 0, bottom: 0, right: 0 }),
    },
    'expo-router': { useLocalSearchParams: () => ({ barathonId: '30' }), useNavigation: () => navigation, router: { replace() {} } },
    '../../../lib/navigation.styles': { navigationControlStyles: {} },
    '../../../lib/navigation': { replaceRootRoute: (r, route) => r.replace(`/${route.name}`) },
    '../../create_barathon/components/RoutingAttribution': nil,
    '../../create_barathon/services/mapLayout.service': { getMapControlsLayout: () => ({}) },
    '../services/activeBarathon.service': { getBarathonById: async () => data },
    '../hooks/useActiveBarathonTracking': tracking,
    '../utils/activeBarathon.timer': time,
    '../styles/activeBarathon.styles': { styles: {} },
    '../components/ActiveBarathonHeader': props => {
      header = props;
      return React.createElement('span', null, String(props.remainingSeconds));
    },
    '../components/ActiveBarathonMap': nil,
    '../components/ActiveBarathonBottomPanel': nil,
    '../components/BarathonRolesModal': nil,
    '../components/ActiveParticipantsModal': nil,
    '../components/ReplaceOrAddStopModal': nil,
    '../components/InviteFriendsModal': nil,
    '../components/PhotoMysteryModal': nil,
    '../services/photoMysteryService': { fetchPhotoMysteryState: async () => { throw Error('offline'); } },
    '../utils/photoMysteryState': {},
    '../../../lib/api': {
      fetchMyRoleInBarathon: async () => ({ role: null }), fetchBarathonRoles: async () => [],
      fetchBarathon: () => { reads++; return firstRead?.promise ?? Promise.resolve(data); },
    },
    '../../../lib/authStorage': { getAccessToken: async () => 'synthetic', getCurrentUserId: async () => 1 },
    '../services/webSocket.service': { subscribeUserSocket: () => () => {}, connectBarathonSocket: config => { sockets = config; }, disconnectBarathonSocket() {}, sendBarathonLocation: () => false },
    '../services/offlineSync.service': { clearCachedBarathon: async () => {},
      getOfflineActionsQueue: async () => [], saveCachedBarathon: async () => {}, flushOfflineActionsQueue: async () => {},
    },
  }).default;
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root = createRoot(container);
  t.after(async () => { await flush(() => root.unmount()); document.body.removeChild(container); });

  await flush(() => root.render(React.createElement(Screen)));
  assert.equal(header.remainingSeconds, 420, 'a skewed wall clock does not affect the initial countdown');
  const stale = deferred();
  firstRead = stale;
  await flush(() => sockets.onOpen());
  assert.equal(reads, 1);
  await flush(() => foregroundChanged('background'));
  assert.equal(header.remainingSeconds, null);

  // The phone slept while its wall clock was set back. REST must re-anchor the timer.
  firstRead = null;
  server += 90_000;
  wall -= 3_600_000;
  data = { ...data, stop_timer: timer(2) };
  await flush(() => foregroundChanged('active'));
  assert.equal(header.remainingSeconds, 330);
  await flush(() => stale.resolve({ ...data, stop_timer: timer(2, { server_now_ms: 50_180_000 }) }));
  assert.equal(header.remainingSeconds, 330, 'a stale pre-lock response cannot restore elapsed time');

  data = {
    ...data, stops: [{ ...stops[0], is_completed: true }, stops[1]],
    stop_timer: timer(3, { started_at_ms: null, deadline_at_ms: null, version: 0 }),
  };
  await flush(() => sockets.onMessage({ type: 'BARATHON_NEXT_STEP' }));
  assert.equal(header.remainingSeconds, 600);
  assert.equal(header.stepLabel, 'Étape 2 / 2');
  await flush(() => root.unmount());
  root = createRoot(container);
  await flush(() => root.render(React.createElement(Screen)));
  assert.equal(header.stepLabel, 'Étape 2 / 2');
  assert.equal(header.remainingSeconds, 600);
});

test('both client clocks produce the same countdown, pause, expiry and discontinuity result', () => {
  const mobileClock = loadSource('utils/activeBarathon.timer.ts', {});
  const file = path.resolve(sourceRoot, '../../../../web/src/lib/barathon/stopTimer.ts');
  const webClock = loadSource(file, {});
  const snapshot = {
    stop_id: 2, version: 1, started_at_ms: 10_000_000, deadline_at_ms: 10_600_000,
    paused_at_ms: null, server_now_ms: 10_090_000, duration_seconds: 600,
  };
  for (const clock of [mobileClock, webClock]) {
    const sent = { monoMs: 2000, wallMs: 99_100_000 };
    const received = { monoMs: 2400, wallMs: 99_100_400 };
    const sample = clock.anchorStopTimer(snapshot, sent, received);
    assert.equal(clock.remainingStopSeconds(sample, 5400), 507);
    assert.equal(clock.remainingStopSeconds(sample, 602_400), 0);
    const paused = clock.anchorStopTimer({ ...snapshot, paused_at_ms: 10_100_000 }, sent, received);
    assert.equal(clock.remainingStopSeconds(paused, 602_400), 500);
    assert.equal(clock.anchorStopTimer(snapshot, sent, { ...received, wallMs: sent.wallMs - 20_000 }), null);
  }
});
