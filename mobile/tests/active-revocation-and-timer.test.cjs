const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { React, createRoot, document, flush } = require('./helpers/photoMysteryHarness.cjs');

const srcRoot = path.resolve(__dirname, '../src');

function loadTs(relativePath, mocks = {}) {
  const file = path.resolve(srcRoot, relativePath);
  const mod = new Module(file, module);
  mod.paths = module.paths;
  mod.require = (name) => {
    if (name === '../../admissions/AdmissionControls') return { __esModule: true, default: () => null, AdmissionModePicker: () => null, AdmissionButton: () => null };
    if (Object.hasOwn(mocks, name)) return mocks[name];
    return require(name);
  };
  mod._compile(
    ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText,
    file
  );
  return mod.exports;
}

function findAll(node, predicate, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (predicate(node)) acc.push(node);
  React.Children.forEach(node.props?.children, (child) => findAll(child, predicate, acc));
  return acc;
}

test('ActiveParticipantsModal shows organizer revoke action with confirmation and forbids self/non-creator removal', async () => {
  const alerts = [];
  const removedCalls = [];
  const updatedCallbackCalls = [];
  let buttons = [];

  const View = ({ children }) => React.createElement('div', null, children);
  const Text = ({ children }) => React.createElement('span', null, children);
  const TouchableOpacity = ({ children, accessibilityLabel, onPress, disabled }) => {
    buttons.push({ accessibilityLabel, onPress, disabled });
    return React.createElement('button', { 'aria-label': accessibilityLabel, disabled }, children);
  };
  const Modal = ({ visible, children }) => (visible ? React.createElement('div', null, children) : null);

  const RN = {
    ActivityIndicator: () => React.createElement('span', null, 'loading'),
    Alert: { alert: (...args) => alerts.push(args) },
    Modal,
    ScrollView: View,
    StyleSheet: { create: (x) => x },
    Text,
    TouchableOpacity,
    View,
  };

  const participants = [
    { id: 1, role: 'creator', user: { id: 10, username: 'OrgaMobile', is_guest: false } },
    { id: 2, role: 'participant', user: { id: 99, username: 'SophieWeb', is_guest: true } },
  ];

  const ModalComp = loadTs('features/active_barathon/components/ActiveParticipantsModal.tsx', {
    react: React,
    'react-native': RN,
    'react-native-safe-area-context': { SafeAreaView: View },
    '@expo/vector-icons': { Ionicons: () => null },
    '../../../lib/navigation.styles': { navigationControlStyles: { close: {} } },
    '../services/activeBarathon.service': {
      removeActiveBarathonParticipant: async (barathonId, userId) => {
        removedCalls.push([barathonId, userId]);
        return {
          id: barathonId,
          name: 'Tournée',
          status: 'started',
          participants: [participants[0]],
          stops: [],
        };
      },
    },
  }).default;

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  // 1. Non-creator sees list but ZERO revoke buttons
  buttons = [];
  await flush(() =>
    root.render(
      React.createElement(ModalComp, {
        visible: true,
        onClose: () => {},
        barathonId: 30,
        participants,
        createdByUserId: 10,
        currentUserId: 99,
        onParticipantRemoved: () => {},
      })
    )
  );
  assert.equal(buttons.filter((b) => String(b.accessibilityLabel || '').startsWith('Retirer ')).length, 0);

  // 2. Organizer sees revoke button for SophieWeb (not for OrgaMobile)
  buttons = [];
  await flush(() =>
    root.render(
      React.createElement(ModalComp, {
        visible: true,
        onClose: () => {},
        barathonId: 30,
        participants,
        createdByUserId: 10,
        currentUserId: 10,
        onParticipantRemoved: (updated, removedId) => updatedCallbackCalls.push([updated, removedId]),
      })
    )
  );
  const revokeButtons = buttons.filter((b) => String(b.accessibilityLabel || '').startsWith('Retirer '));
  assert.equal(revokeButtons.length, 1);
  assert.equal(revokeButtons[0].accessibilityLabel, 'Retirer SophieWeb');

  // 3. Clicking Retirer triggers confirmation alert before calling API
  await flush(() => revokeButtons[0].onPress());
  assert.equal(removedCalls.length, 0);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0][0], 'Retirer le participant');

  // 4. Confirming invokes DELETE service and callback
  await flush(() => alerts[0][2][1].onPress());
  assert.deepEqual(removedCalls, [[30, 99]]);
  assert.equal(updatedCallbackCalls.length, 1);
  assert.equal(updatedCallbackCalls[0][1], 99);

  await flush(() => root.unmount());
  document.body.removeChild(container);
});

test('webSocket.service stops reconnecting on close code 1008 and forwards close code', (t) => {
  const sockets = [];
  const closes = [];
  const scheduled = [];

  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      sockets.push(this);
    }
    close() {
      this.readyState = MockWebSocket.CLOSED;
    }
  }

  const prevWs = global.WebSocket;
  const prevSetTimeout = global.setTimeout;
  global.WebSocket = MockWebSocket;
  global.setTimeout = (fn, ms) => {
    scheduled.push(ms);
    return { unref() {} };
  };
  t.after(() => {
    global.WebSocket = prevWs;
    global.setTimeout = prevSetTimeout;
  });

  const wsSvc = loadTs('features/active_barathon/services/webSocket.service.ts', {
    './photoMysteryEvents': { emitPhotoMysteryEvent: () => {} },
    '../types/webSocker.types': {},
  });

  wsSvc.connectBarathonSocket({
    apiBaseUrl: 'https://staging.example.test',
    token: 'tok',
    barathonId: 30,
    onMessage: () => {},
    onClose: (code) => closes.push(code),
  });

  assert.equal(sockets.length, 1);
  const errors = [];
  const origConsoleError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    sockets[0].onerror(new Error('transport interrupted'));
  } finally {
    console.error = origConsoleError;
  }
  assert.equal(errors.length, 0, 'socket.onerror must not call console.error (prevents Expo Go LogBox noise and URL leaks)');
  sockets[0].onclose({ code: 1008 });
  assert.deepEqual(closes, [1008]);
  assert.equal(scheduled.length, 0, 'Must NOT schedule reconnect after 1008 revocation');
  wsSvc.disconnectBarathonSocket();
});

for (const channel of ['barathon', 'user']) {
  test(`webSocket.service isolates stale ${channel} socket callbacks across replacement and disconnect`, (t) => {
    const sockets = [];
    const photoEvents = [];
    const intervals = new Map();
    const timeouts = new Map();
    const clearedIntervals = [];
    const clearedTimeouts = [];
    let nextTimerId = 1;

    class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 3;
      constructor(url) {
        this.url = url;
        this.readyState = MockWebSocket.CONNECTING;
        this.sent = [];
        sockets.push(this);
      }
      send(data) {
        this.sent.push(data);
      }
      close() {
        this.readyState = MockWebSocket.CLOSED;
        // Simulate synchronous close event delivery on explicit close/replacement
        this.onclose?.({ code: 1000 });
      }
    }

    const prevWs = global.WebSocket;
    const prevSetTimeout = global.setTimeout;
    const prevClearTimeout = global.clearTimeout;
    const prevSetInterval = global.setInterval;
    const prevClearInterval = global.clearInterval;

    global.WebSocket = MockWebSocket;
    global.setTimeout = (fn, ms) => {
      const id = nextTimerId++;
      timeouts.set(id, { fn, ms });
      return id;
    };
    global.clearTimeout = (id) => {
      clearedTimeouts.push(id);
      timeouts.delete(id);
    };
    global.setInterval = (fn, ms) => {
      const id = nextTimerId++;
      intervals.set(id, { fn, ms });
      return id;
    };
    global.clearInterval = (id) => {
      clearedIntervals.push(id);
      intervals.delete(id);
    };

    const wsSvc = loadTs('features/active_barathon/services/webSocket.service.ts', {
      './photoMysteryEvents': { emitPhotoMysteryEvent: (e) => photoEvents.push(e) },
      '../types/webSocker.types': {},
    });

    const connect = (cfg) =>
      channel === 'barathon'
        ? wsSvc.connectBarathonSocket({ barathonId: 30, ...cfg })
        : wsSvc.connectUserSocket(cfg);
    const disconnect = () =>
      channel === 'barathon'
        ? wsSvc.disconnectBarathonSocket()
        : wsSvc.disconnectUserSocket();

    t.after(() => {
      disconnect();
      global.WebSocket = prevWs;
      global.setTimeout = prevSetTimeout;
      global.clearTimeout = prevClearTimeout;
      global.setInterval = prevSetInterval;
      global.clearInterval = prevClearInterval;
    });

    const firstEvents = [];
    const secondEvents = [];

    connect({
      apiBaseUrl: 'https://staging.example.test',
      token: 'tok-1',
      onOpen: () => firstEvents.push('open'),
      onMessage: (m) => firstEvents.push(['message', m.type]),
      onClose: (code) => firstEvents.push(['close', code]),
    });
    assert.equal(sockets.length, 1);
    const s1 = sockets[0];
    s1.readyState = MockWebSocket.OPEN;
    s1.onopen();
    assert.deepEqual(firstEvents, ['open']);
    assert.equal(intervals.size, 1);

    // Replace s1 with s2 (s1.close() fires synchronous onclose(1000) which must be ignored)
    connect({
      apiBaseUrl: 'https://staging.example.test',
      token: 'tok-2',
      onOpen: () => secondEvents.push('open'),
      onMessage: (m) => secondEvents.push(['message', m.type]),
      onClose: (code) => secondEvents.push(['close', code]),
    });
    assert.equal(sockets.length, 2);
    const s2 = sockets[1];
    assert.deepEqual(firstEvents, ['open'], 'synchronous close on replacement must not fire old onClose');

    s2.readyState = MockWebSocket.OPEN;
    s2.onopen();
    assert.deepEqual(secondEvents, ['open']);
    assert.equal(intervals.size, 1);
    const [s2PingId, s2Ping] = intervals.entries().next().value;

    // Late stale callbacks on s1 must NOT clear s2's ping, emit events, fire onOpen/onClose, poison explicitClose, or schedule reconnects
    s1.onopen();
    s1.onmessage({ data: JSON.stringify({ type: 'PHOTO_MYSTERY_UPDATE', barathon_id: 30 }) });
    s1.onerror(new Error('stale socket error'));
    s1.onclose({ code: 1006 });
    s1.onclose({ code: 1008 });

    assert.deepEqual(firstEvents, ['open']);
    assert.equal(photoEvents.length, 0);
    assert.equal(intervals.has(s2PingId), true, 'stale s1 close must not clear s2 ping interval');
    assert.equal(timeouts.size, 0, 'stale s1 close must not schedule duplicate reconnect');

    // Active s2 ping continues sending on s2 only
    s2Ping.fn();
    assert.equal(s1.sent.length, 0);
    assert.deepEqual(JSON.parse(s2.sent[0]), { type: 'PING' });

    // Active s2 transient close (1006) forwards code, clears s2 ping, and schedules 1000ms reconnect (not poisoned by stale s1 1008)
    s2.readyState = MockWebSocket.CLOSED;
    s2.onclose({ code: 1006 });
    assert.deepEqual(secondEvents, ['open', ['close', 1006]]);
    assert.equal(intervals.has(s2PingId), false);
    assert.equal(timeouts.size, 1);
    const [retry1Id, retry1] = timeouts.entries().next().value;
    assert.equal(retry1.ms, 1000);
    timeouts.delete(retry1Id);

    // Run reconnect -> creates s3
    retry1.fn();
    assert.equal(sockets.length, 3);
    const s3 = sockets[2];

    // Late stale s1.onopen() must NOT reset retryCount for s2/s3 session
    s1.onopen();
    assert.deepEqual(firstEvents, ['open']);
    assert.equal(intervals.size, 0);

    // Active s3 transient close (undefined event -> defaults to 1006) uses backed-off delay 1500ms (retryCount stayed 1)
    s3.readyState = MockWebSocket.CLOSED;
    s3.onclose();
    assert.deepEqual(secondEvents, ['open', ['close', 1006], ['close', 1006]]);
    assert.equal(timeouts.size, 1);
    const [retry2Id, retry2] = timeouts.entries().next().value;
    assert.equal(retry2.ms, 1500);
    timeouts.delete(retry2Id);

    // Run reconnect -> creates s4, which receives server revocation 1008 -> stops reconnecting
    retry2.fn();
    assert.equal(sockets.length, 4);
    const s4 = sockets[3];
    s4.readyState = MockWebSocket.CLOSED;
    s4.onclose({ code: 1008 });
    assert.deepEqual(secondEvents.at(-1), ['close', 1008]);
    assert.equal(timeouts.size, 0, 'Must NOT schedule reconnect after 1008 on active socket');

    // Explicit disconnect detaches and ignores late onclose
    connect({
      apiBaseUrl: 'https://staging.example.test',
      token: 'tok-3',
      onMessage: () => {},
      onClose: (code) => secondEvents.push(['unexpected-close', code]),
    });
    const s5 = sockets[4];
    disconnect();
    s5.onclose({ code: 1006 });
    assert.equal(
      secondEvents.some((e) => Array.isArray(e) && e[0] === 'unexpected-close'),
      false,
      'Late onclose after explicit disconnect must be ignored'
    );
    assert.equal(timeouts.size, 0);
  });
}

test('ActiveBarathonScreen handles timer expiration (00:00) without closing and permits next-step, and stops GPS/WS on 1008 revocation', async (t) => {
  let mono = 1000;
  let wall = 1_700_000_000_000;
  let server = 50_000_000;
  t.mock.method(Date, 'now', () => wall);
  t.mock.method(performance, 'now', () => mono);

  const alerts = [];
  const navigations = [];
  const trackingStops = [];
  const nextStepCalls = [];
  const socketDisconnects = [];
  let headerProps = null;
  let panelProps = null;
  let mapProps = null;
  let participantsModalProps = null;
  let socketConfig = null;

  const appState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
  const View = ({ children }) => React.createElement('div', null, children);
  const nil = () => null;
  const time = loadTs('features/active_barathon/utils/activeBarathon.timer.ts', {});

  const stops = [
    { id: 101, name: 'Bar Un', stop_type: 'bar', latitude: 43.601, longitude: 1.441, stop_order: 1, is_completed: false },
    { id: 102, name: 'Bar Deux', stop_type: 'bar', latitude: 43.602, longitude: 1.442, stop_order: 2, is_completed: false },
  ];
  let barathonData = {
    id: 30,
    name: 'Barathon Qualif',
    status: 'started',
    created_by_user_id: 10,
    join_code: 'RUSH-Q',
    participants: [
      { id: 1, role: 'creator', user: { id: 10, username: 'Orga', is_guest: false } },
      { id: 2, role: 'participant', user: { id: 99, username: 'Guest', is_guest: true } },
    ],
    stops,
    stop_timer: {
      stop_id: 101,
      version: 1,
      started_at_ms: 49_935_000,
      deadline_at_ms: 49_995_000, // already expired 5s ago!
      paused_at_ms: null,
      server_now_ms: server,
      duration_seconds: 60,
    },
  };

  const tracking = loadTs('features/active_barathon/hooks/useActiveBarathonTracking.ts', {
    react: React,
    'react-native': { AppState: appState },
    'expo-location': {
      Accuracy: { High: 1 },
      requestForegroundPermissionsAsync: async () => ({ granted: false }),
      getCurrentPositionAsync: async () => ({ coords: { latitude: 43.6, longitude: 1.4 } }),
    },
    '../utils/activeBarathon.distance': { getDistanceMeters: () => 5 },
    '../utils/activeBarathon.timer': time,
    '../services/activeBarathonNotifications.service': {
      cancelStopNotifications: async () => {},
      ensureNotificationPermissions: async () => {},
      scheduleFiveMinutesLeftNotification: async () => null,
      scheduleOvertimeNotification: async () => null,
    },
    '../services/activeBarathonNavigation.service': { openWalkingDirectionsInGoogleMaps: async () => {} },
  });

  const Screen = loadTs('features/active_barathon/screens/ActiveBarathonScreen.tsx', {
    react: React,
    'react-native': {
      AppState: appState,
      Alert: { alert: (...args) => alerts.push(args) },
      useWindowDimensions: () => ({ height: 900 }),
      ActivityIndicator: nil,
      View,
      Text: 'span',
      Modal: nil,
      TextInput: nil,
      TouchableOpacity: nil,
      ScrollView: View,
    },
    'react-native-safe-area-context': {
      SafeAreaView: View,
      useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    },
    'expo-router': {
      useLocalSearchParams: () => ({ barathonId: '30' }),
      useNavigation: () => ({ getState: () => ({ index: 0 }) }),
      router: { replace: (val) => navigations.push(val) },
    },
    '../../../lib/navigation.styles': { navigationControlStyles: {} },
    '../../../lib/navigation': { replaceRootRoute: (r, route) => r.replace(`/${route.name}`) },
    '../../create_barathon/components/RoutingAttribution': nil,
    '../../create_barathon/services/mapLayout.service': { getMapControlsLayout: () => ({}) },
    '../services/activeBarathon.service': {
      getBarathonById: async () => barathonData,
      getMyActiveBarathon: async () => barathonData,
      advanceBarathonNextStep: async (bId, stopId) => {
        nextStepCalls.push([bId, stopId]);
        barathonData = {
          ...barathonData,
          stops: [{ ...stops[0], is_completed: true }, stops[1]],
          stop_timer: {
            stop_id: 102,
            version: 0,
            started_at_ms: null,
            deadline_at_ms: null,
            paused_at_ms: null,
            server_now_ms: server + 1000,
            duration_seconds: 60,
          },
        };
        return { success: true, completed_stop_id: stopId, next_stop_index: 1, next_stop_id: 102 };
      },
    },
    '../hooks/useActiveBarathonTracking': {
      useActiveBarathonTracking: (params) => {
        const res = tracking.useActiveBarathonTracking(params);
        return {
          ...res,
          stopTracking: () => {
            trackingStops.push(true);
            res.stopTracking();
          },
        };
      },
    },
    '../utils/activeBarathon.timer': time,
    '../styles/activeBarathon.styles': { styles: {} },
    '../components/ActiveBarathonHeader': (props) => {
      headerProps = props;
      return null;
    },
    '../components/ActiveBarathonMap': (props) => {
      mapProps = props;
      return null;
    },
    '../components/ActiveBarathonBottomPanel': (props) => {
      panelProps = props;
      return null;
    },
    '../components/BarathonRolesModal': nil,
    '../components/ActiveParticipantsModal': (props) => {
      participantsModalProps = props;
      return null;
    },
    '../components/ReplaceOrAddStopModal': nil,
    '../components/InviteFriendsModal': nil,
    '../components/PhotoMysteryModal': nil,
    '../services/photoMysteryService': { fetchPhotoMysteryState: async () => ({ enabled: false, items: [] }) },
    '../utils/photoMysteryState': { reconcilePhotoMysteryState: () => ({ shouldUpdate: false }) },
    '../../../lib/api': {
      API_BASE_URL: 'https://staging.example.test',
      fetchMyRoleInBarathon: async () => ({ role: 'Maître du trajet' }),
      fetchBarathonRoles: async () => [],
      fetchBarathon: async () => barathonData,
    },
    '../../../lib/authStorage': {
      getAccessToken: async () => 'tok',
      getCurrentUserId: async () => 10,
    },
    '../services/webSocket.service': {
      subscribeUserSocket: () => () => {},
      connectBarathonSocket: (cfg) => { socketConfig = cfg; },
      disconnectBarathonSocket: () => socketDisconnects.push(true),
      sendBarathonLocation: () => false,
    },
    '../services/offlineSync.service': { clearCachedBarathon: async () => {},
      getOfflineActionsQueue: async () => [],
      saveCachedBarathon: async () => {},
      flushOfflineActionsQueue: async () => {},
    },
  }).default;

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  let unmounted = false;
  t.after(async () => {
    if (!unmounted) {
      await flush(() => root.unmount());
    }
    document.body.removeChild(container);
  });

  await flush(() => root.render(React.createElement(Screen)));

  // 1. Timer expired (0s remaining): barathon stays active in 'Temps dépassé' and allows next-step
  assert.equal(headerProps.remainingSeconds, 0);
  assert.equal(headerProps.phaseLabel, 'Temps dépassé');
  assert.equal(headerProps.stepLabel, 'Étape 1 / 2');
  assert.equal(navigations.length, 0);
  assert.equal(typeof panelProps.onNextStep, 'function');

  await flush(() => panelProps.onNextStep());
  assert.deepEqual(nextStepCalls, [[30, 101]]);
  assert.equal(headerProps.stepLabel, 'Étape 2 / 2');
  assert.equal(headerProps.remainingSeconds, 60);

  // 2. Organizer receives friend location and revokes guest -> marker disappears
  await flush(() => socketConfig.onMessage({
    type: 'FRIEND_LOCATION_UPDATE',
    payload: { user_id: 99, username: 'Guest', latitude: 43.605, longitude: 1.445, is_guest: true },
  }));
  assert.equal(mapProps.friendLocations.length, 1);

  await flush(() => participantsModalProps.onParticipantRemoved({
    ...barathonData,
    participants: [barathonData.participants[0]],
  }, 99));
  assert.equal(mapProps.friendLocations.length, 0);

  // 3. Mobile participant receives WS close 1008 -> stops GPS, disconnects WS, alerts, navigates home
  await flush(() => socketConfig.onClose(1008));
  assert.ok(trackingStops.length >= 1);
  assert.ok(socketDisconnects.length >= 1);
  assert.equal(alerts.at(-1)[0], 'Accès interrompu');
  assert.equal(navigations.at(-1), '/home');

  // 4. Stale socket callbacks after unmount are ignored (defense in depth)
  const alertsBeforeUnmount = alerts.length;
  const navigationsBeforeUnmount = navigations.length;
  await flush(() => root.unmount());
  unmounted = true;
  await flush(() => socketConfig.onOpen?.());
  await flush(() => socketConfig.onMessage?.({ type: 'BARATHON_STOPPED' }));
  await flush(() => socketConfig.onClose?.(1008));
  assert.equal(alerts.length, alertsBeforeUnmount);
  assert.equal(navigations.length, navigationsBeforeUnmount);
});
