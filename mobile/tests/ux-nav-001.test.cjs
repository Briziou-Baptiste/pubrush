const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const React = require('react');
const { StackRouter, CommonActions, StackActions } = require('@react-navigation/routers');
const { StackRouter: ExpoStackRouter } = require('expo-router/build/react-navigation/routers/StackRouter');
const { BaseRouter: ExpoBaseRouter } = require('expo-router/build/react-navigation/routers/BaseRouter');
const { RouterActionHandling } = require('expo-router/build/react-navigation/routers/types');
const src = path.resolve(__dirname, '../src');

function load(relative, mocks = {}) {
  const file = path.resolve(src, relative);
  const mod = new Module(file, module);
  mod.paths = module.paths;
  mod.require = name => {
    if (name === '../../admissions/AdmissionControls') return { __esModule: true, default: () => null, AdmissionModePicker: () => null, AdmissionButton: () => null };
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (name.endsWith('.png')) return name;
    if (name.startsWith('.')) {
      const target = path.resolve(path.dirname(file), name);
      const found = ['.ts', '.tsx'].find(ext => fs.existsSync(target + ext));
      if (found) return load(path.relative(src, target + found), mocks);
    }
    return require(name);
  };
  mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, file);
  return mod.exports;
}
const policy = load('lib/navigation.ts');
function harness(initial, overrides = {}) {
  const effects = [], values = [], alerts = [];
  let cursor = 0;
  const hooks = { ...React, useState: init => {
    const index = cursor++;
    if (!(index in values)) values[index] = Object.hasOwn(overrides, index) ? overrides[index] : typeof init === 'function' ? init() : init;
    return [values[index], value => { values[index] = typeof value === 'function' ? value(values[index]) : value; }];
  }, useEffect: fn => effects.push(fn), useMemo: fn => fn(), useCallback: fn => fn,
  useRef: value => ({ current: value }) };
  return { effects, values, alerts, hooks, render: fn => { cursor = 0; return fn(); },
    RN: { View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', Pressable: 'Pressable',
      Modal: 'Modal', ScrollView: 'ScrollView', TextInput: 'TextInput', ActivityIndicator: 'Spinner',
      KeyboardAvoidingView: 'KeyboardAvoidingView', Platform: { OS: initial || 'ios' },
      StyleSheet: { create: x => x }, Alert: { alert: (...args) => alerts.push(args) } } };
}
function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  return React.Children.toArray(node.props?.children).map(child => find(child, predicate)).find(Boolean);
}
function stack(routes, sdk58 = false) {
  const routeNames = ['index','login','home','active-barathon', ...Object.keys(policy.navigationTitles)];
  const options = { routeNames, routeParamList: {}, routeGetIdList: {} };
  const actions = [];
  if (sdk58) {
    const reducer = ExpoStackRouter({ initialRouteName: routes[0].name });
    let state = {
      key: 'stack-root',
      type: 'stack',
      stale: false,
      routeKeySeq: routes.length,
      routeNames,
      index: routes.length - 1,
      routes: routes.map((r, idx) => ({ key: `${r.name}-${idx}`, ...r })),
    };
    function dispatch(action) {
      actions.push(action);
      const result = reducer.getStateForAction(state, action, options);
      assert.notEqual(result, RouterActionHandling.Unhandled, `SDK 58 rejected navigation action ${action.type}`);
      assert.ok(result && result.state, `Unhandled navigation action ${action.type}`);
      state = result.state;
    }
    const toRoute = href => {
      const rawPath = typeof href === 'string' ? href : href.pathname;
      const name = rawPath === '/join' ? 'join/index' : String(rawPath).replace(/^\//, '');
      const params = typeof href === 'string' ? undefined : href.params;
      return { name, params };
    };
    const router = {
      canDismiss: () => state.routes.length > 1,
      dismissAll: () => dispatch(StackActions.popToTop()),
      push: href => {
        const target = toRoute(href);
        dispatch(StackActions.push(target.name, target.params));
      },
      replace: href => {
        const target = toRoute(href);
        dispatch(StackActions.replace(target.name, target.params));
      },
    };
    return {
      actions, router, dispatch,
      reset: payload => dispatch(CommonActions.reset(payload)),
      goBack: () => dispatch(StackActions.pop()),
      canGoBack: () => state.index > 0,
      getState: () => state,
      getCurrentRoute: () => state.routes[state.index],
      isReady: () => true,
    };
  }
  const reducer = StackRouter({ initialRouteName: routes[0].name });
  let state = reducer.getInitialState(options);
  function dispatch(action) {
    actions.push(action);
    const next = reducer.getStateForAction(state, action, options);
    assert.ok(next, `Unhandled navigation action ${action.type}`);
    state = reducer.getRehydratedState(next, options);
  }
  dispatch(CommonActions.reset({ index: routes.length - 1, routes }));
  actions.length = 0;
  const toRoute = href => {
    const rawPath = typeof href === 'string' ? href : href.pathname;
    const name = rawPath === '/join' ? 'join/index' : String(rawPath).replace(/^\//, '');
    const params = typeof href === 'string' ? undefined : href.params;
    return { name, params };
  };
  const router = {
    canDismiss: () => state.routes.length > 1,
    dismissAll: () => dispatch(StackActions.popToTop()),
    replace: href => {
      const target = toRoute(href);
      dispatch(StackActions.replace(target.name, target.params));
    },
  };
  return { actions, router, dispatch, reset: payload => dispatch(CommonActions.reset(payload)), goBack: () => dispatch(StackActions.pop()),
    canGoBack: () => state.index > 0, getState: () => state, getCurrentRoute: () => state.routes[state.index], isReady: () => true };
}
function layout(nav) {
  const h = harness();
  let androidBack, removed = false;
  const Stack = Object.assign('Stack', { Screen: 'Screen' });
  const Root = load('app/_layout.tsx', {
    react: h.hooks, '@react-navigation/native': { CommonActions },
    'react-native': { ...h.RN, BackHandler: { addEventListener: (event, fn) => {
      assert.equal(event, 'hardwareBackPress'); androidBack = fn;
      return { remove: () => { removed = true; } };
    } } }, '@expo/vector-icons': { Ionicons: 'Icon' },
    'expo-router': { Stack, router: nav.router, useNavigationContainerRef: () => nav, usePathname: () => '/' + nav.getCurrentRoute().name },
    '../lib/authStorage': {}, '../features/active_barathon/services/webSocket.service': {},
    '../features/home/hooks/useUserLocation': {},
  }).default;
  const tree = h.render(Root);
  const cleanup = h.effects[0]();
  return { options: () => tree.props.screenOptions({ route: nav.getCurrentRoute(), navigation: nav }),
    androidBack: () => androidBack(), cleanup, removed: () => removed };
}

test('real StackRouter + header: recap returns to the same map, then updated configuration, without duplicate routes', () => {
  const bars = JSON.stringify([{ id: '1', name: 'Delirium', latitude: 43.607, longitude: 1.451 }]);
  const nav = stack([{ name: 'home' }, { name: 'create-barathon', params: { initialName: 'Vendredi' } },
    { name: 'create-barathon-map', params: { name: 'Vendredi' } }, { name: 'create-barathon-recap' }]);
  const originalMap = nav.getState().routes[2];
  const ui = layout(nav);
  const back = ui.options().headerLeft();
  assert.equal(back.props.accessibilityLabel, 'Retour');
  assert.deepEqual([back.props.style({ pressed: false }).width, back.props.style({ pressed: false }).height], [48, 48]);
  back.props.onPress();
  assert.equal(nav.getCurrentRoute().key, originalMap.key);
  const state = nav.getState();
  const update = policy.draftParentUpdate(state.routes, nav.getCurrentRoute().key, bars);
  nav.dispatch({ ...CommonActions.setParams(update.params), source: update.key });
  ui.options().headerLeft().props.onPress();
  assert.equal(nav.getCurrentRoute().name, 'create-barathon');
  assert.equal(nav.getCurrentRoute().params.initialName, 'Vendredi');
  assert.equal(nav.getCurrentRoute().params.initialStopsJson, bars);
  assert.equal(nav.getState().routes.length, 2);
});

test('cold/direct screen openings: header and Android system back use the same destination', () => {
  const cases = { register: 'login', 'forgot-password': 'login', 'reset-password': 'forgot-password',
    profile: 'home', 'profile-details': 'profile', planned: 'home', past: 'home',
    expenses: 'profile', 'barathon-expenses': 'expenses', 'barathon-details': 'planned',
    'saved-barathons': 'profile', 'start-barathon-roles': 'planned', events: 'home', 'partner-event-map': 'events' };
  for (const [name, target] of Object.entries(cases)) for (const method of ['header','hardware']) {
    const nav = stack([{ name }], true);
    const ui = layout(nav);
    if (method === 'header') ui.options().headerLeft().props.onPress();
    else assert.equal(ui.androidBack(), true);
    assert.equal(nav.getCurrentRoute().name, target, `${name} ${method}`);
    assert.equal(nav.getState().routes.length, 1);
    assert.equal(nav.actions.some(a => a.type === 'RESET'), false);
    ui.cleanup(); assert.equal(ui.removed(), true);
  }
});

test('direct recap → map → configuration restores bars, schedule and entered parameters', () => {
  const params = { name: 'Vendredi', startDateTimeIso: '2026-10-30T19:00:00.000Z',
    travelTime: '12', maxTimeInBar: '45', stopsJson: '[{"id":"bar-1"}]' };
  const nav = stack([{ name: 'create-barathon-recap', params }]);
  const ui = layout(nav);
  ui.options().headerLeft().props.onPress();
  assert.equal(nav.getCurrentRoute().params.initialStopsJson, params.stopsJson);
  ui.options().headerLeft().props.onPress();
  assert.deepEqual(nav.getCurrentRoute().params, { initialName: 'Vendredi', initialStartDateTimeIso: params.startDateTimeIso,
    initialTravelTime: '12', initialMaxTimeInBar: '45', initialStopsJson: params.stopsJson });
  assert.equal(policy.draftParentUpdate([{ name: 'create-barathon-map', key: 'direct' }], 'direct', '[]'), null);
});

test('summary after active session, history or deep link returns to its list and never setup/active without RESET', () => {
  for (const source of ['active', 'past', undefined]) {
    const nav = stack([{ name: 'home' }, { name: 'start-barathon-roles' },
      { name: 'barathon-stop-summary', params: { source, barathonId: '42' } }], true);
    const ui = layout(nav);
    ui.options().headerLeft().props.onPress();
    assert.equal(nav.getCurrentRoute().name, policy.summaryDestination({ source }));
    assert.equal(nav.getState().routes.some(r => ['start-barathon-roles','active-barathon'].includes(r.name)), false);
    assert.equal(nav.actions.some(a => a.type === 'RESET'), false);
    ui.cleanup();
  }
  // Normal navigation from past preserves native goBack to past
  const fromPast = stack([{ name: 'home' }, { name: 'past' },
    { name: 'barathon-stop-summary', params: { source: 'past', barathonId: '42' } }], true);
  const uiPast = layout(fromPast);
  assert.equal(uiPast.androidBack(), false);
  uiPast.options().headerLeft().props.onPress();
  assert.equal(fromPast.getCurrentRoute().name, 'past');
  assert.deepEqual(fromPast.getState().routes.map(r => r.name), ['home', 'past']);
  assert.equal(fromPast.actions.some(a => a.type === 'RESET'), false);
  uiPast.cleanup();
});

test('normal history keeps Android/native gesture handling; home/login/active have no artificial return', () => {
  const nav = stack([{ name: 'home' }, { name: 'profile' }, { name: 'profile-details' }]);
  const ui = layout(nav);
  assert.equal(ui.androidBack(), false);
  ui.options().headerLeft().props.onPress();
  assert.equal(nav.getCurrentRoute().name, 'profile');
  for (const name of ['home','login','active-barathon']) {
    const root = layout(stack([{ name }]));
    assert.equal(root.options().headerShown, false);
    assert.equal(root.androidBack(), false);
  }
});

test('unsaved guard: cancel retains data, discard replays the exact native action, busy blocks departure', () => {
  let blocked, callback, focused = true;
  const dispatched = [], h = harness();
  const { useUnsavedNavigation } = load('hooks/useUnsavedNavigation.ts', {
    'expo-router': {
      useNavigation: () => ({ dispatch: action => dispatched.push(action) }),
      useIsFocused: () => focused,
      usePreventRemove: (value, cb) => { blocked = value; callback = cb; },
    },
    'react-native': h.RN,
  });
  const action = StackActions.pop();
  useUnsavedNavigation(true); assert.equal(blocked, true); callback({ data: { action } });
  assert.equal(h.alerts[0][2][0].style, 'cancel'); assert.equal(dispatched.length, 0);
  h.alerts[0][2][1].onPress(); assert.equal(dispatched[0], action);
  useUnsavedNavigation(true, true); callback({ data: { action } });
  assert.equal(h.alerts[1][0], 'Enregistrement en cours'); assert.equal(h.alerts[1][2], undefined);
  focused = false; useUnsavedNavigation(true); assert.equal(blocked, false);
  focused = true; useUnsavedNavigation(false); assert.equal(blocked, false);
});

test('native Android date picker: dismissal cancels, selection confirms once and closes; iOS waits for validation', () => {
  for (const os of ['android','ios']) {
    const h = harness(os), confirmations = [];
    const DateField = load('features/create_barathon/components/DateTimeModalField.tsx', {
      react: h.hooks, 'react-native': h.RN, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
      '@react-native-community/datetimepicker': 'DateTimePicker',
    }).default;
    const props = { label: 'Date', mode: 'date', value: null, onConfirm: date => confirmations.push(date) };
    const render = () => h.render(() => DateField(props));
    let tree = render();
    find(tree, n => n.type === 'DateTimePicker').props.onChange({ type: 'dismissed' });
    assert.equal(confirmations.length, 0);
    const date = new Date('2026-10-30T19:00:00Z');
    find(tree, n => n.type === 'DateTimePicker').props.onChange({ type: 'set' }, date);
    if (os === 'ios') {
      assert.equal(confirmations.length, 0);
      tree = render();
      find(tree, n => n.type === 'TouchableOpacity' && find(n, child => child.type === 'Text' && child.props.children === 'Valider')).props.onPress();
    }
    assert.deepEqual(confirmations, [date]);
    assert.equal(h.values[0], false);
  }
});

test('successful login and registration clear the auth stack instead of returning to an obsolete form', async () => {
  const cases = [
    { screen: 'Login', initialRoutes: [{ name: 'login' }] },
    { screen: 'Login', initialRoutes: [{ name: 'login' }, { name: 'forgot-password' }, { name: 'login' }] },
    { screen: 'Register', initialRoutes: [{ name: 'login' }, { name: 'register' }] },
  ];
  for (const { screen, initialRoutes } of cases) {
    const registering = screen === 'Register';
    const h = harness('ios', registering
      ? { 0: 'navigation@example.test', 1: 'Navigation', 2: 'test-password-only' }
      : { 0: 'navigation@example.test', 1: 'test-password-only' });
    const nav = stack(initialRoutes, true);
    let stored = false;
    const unsavedCalls = [];
    const Screen = load(`features/auth/screens/${screen}Screen.tsx`, {
      react: h.hooks, 'react-native': { ...h.RN, SafeAreaView: 'SafeAreaView', Image: 'Image' },
      'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
      '@expo/vector-icons': { Ionicons: 'Icon' },
      '@react-navigation/native': {}, '@react-navigation/elements': { useHeaderHeight: () => 96 },
      'expo-router': { Link: 'Link', useNavigation: () => nav, router: nav.router }, 'expo-web-browser': {}, 'expo-secure-store': {},
      '../../../hooks/useUnsavedNavigation': { useUnsavedNavigation: (...args) => unsavedCalls.push(args) },
      '../../../lib/api': { loginUser: async () => ({ access_token: 'fake-session' }), registerUser: async () => {}, fetchRegistrationPolicy: async () => ({ beta_invite_only: false }), checkUsernameAvailability: async () => true },
      '../../../lib/authStorage': { saveSession: async () => { stored = true; } },
    }).default;
    const tree = h.render(Screen);
    const submit = find(tree, n => n.type === 'TouchableOpacity' && find(n, c => c.type === 'Text' && c.props.children === (registering ? 'Créer mon compte' : 'Se connecter')));
    assert.ok(submit);
    await submit.props.onPress();
    if (registering) {
      assert.deepEqual(unsavedCalls[0], [true, false]);
      h.effects.length = 0;
      h.render(Screen);
      assert.deepEqual(unsavedCalls.at(-1), [false, false]);
      h.effects[0]();
    }
    assert.equal(stored, true);
    assert.equal(h.alerts.length, 0);
    assert.deepEqual(nav.getState().routes.map(r => r.name), ['home']);
    assert.equal(nav.canGoBack(), false);
    assert.equal(nav.actions.some(a => a.type === 'RESET'), false);
  }
});

test('private beta mobile registration validates its invitation, sends the code and handles 403', async () => {
  for (const requiredByPolicy of [true, false]) {
    const h = harness('ios', { 0: 'BetaMobile@example.test', 1: 'BetaMobile', 2: 'password123' });
    const nav = stack([{ name: 'login' }, { name: 'register' }], true);
    const attempts = [];
    let loginCount = 0;
    let savedToken;
    const validCode = `beta_${'A'.repeat(43)}`;
    const Screen = load('features/auth/screens/RegisterScreen.tsx', {
      react: h.hooks, 'react-native': { ...h.RN, Image: 'Image' },
      'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
      '@expo/vector-icons': { Ionicons: 'Icon' },
      '@react-navigation/elements': { useHeaderHeight: () => 96 },
      'expo-router': { Link: 'Link', router: nav.router }, 'expo-web-browser': {},
      '../../../hooks/useUnsavedNavigation': { useUnsavedNavigation: () => {} },
      '../../../lib/api': {
        fetchRegistrationPolicy: async () => ({ beta_invite_only: requiredByPolicy }),
        checkUsernameAvailability: async () => true,
        registerUser: async payload => {
          attempts.push(payload);
          if (payload.beta_invite_code !== validCode) {
            throw Object.assign(new Error('Un code d’invitation bêta valide est nécessaire.'), { status: 403 });
          }
        },
        loginUser: async () => { loginCount++; return { access_token: 'qualified-session' }; },
      },
      '../../../lib/authStorage': { saveSession: async token => { savedToken = token; } },
    }).default;
    let tree = h.render(Screen);
    const cleanup = h.effects[2]();
    await Promise.resolve();
    tree = h.render(Screen);
    const betaInput = () => find(tree, node => node.type === 'TextInput' && node.props.accessibilityLabel === 'Code d’invitation bêta');
    const submit = () => find(tree, node => node.type === 'TouchableOpacity' && find(node, child => child.type === 'Text' && child.props.children === 'Créer mon compte')).props.onPress();
    assert.equal(Boolean(betaInput()), requiredByPolicy);
    if (requiredByPolicy) {
      betaInput().props.onChangeText('   ');
      tree = h.render(Screen);
      await submit();
      assert.equal(attempts.length, 0, 'empty invitation must be rejected before the request');
      assert.equal(h.alerts.at(-1)[0], 'Invitation bêta');
      betaInput().props.onChangeText('bad-code');
      tree = h.render(Screen);
    }
    await submit();
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].beta_invite_code, requiredByPolicy ? 'bad-code' : undefined);
    assert.equal(h.alerts.at(-1)[0], 'Inscription impossible');
    assert.match(h.alerts.at(-1)[1], /invitation bêta/);
    assert.equal(loginCount, 0);
    assert.equal(savedToken, undefined);
    tree = h.render(Screen);
    assert.ok(betaInput(), '403 must show the invitation field even when policy was public');
    betaInput().props.onChangeText(`  ${validCode}  `);
    tree = h.render(Screen);
    await submit();
    assert.equal(attempts[1].beta_invite_code, validCode);
    assert.equal(attempts[1].email, 'betamobile@example.test');
    assert.equal(loginCount, 1);
    assert.equal(savedToken, 'qualified-session');
    cleanup();
  }
});

test('participants modal uses the same guarded closure for the top close button and Android back', () => {
  const h = harness('ios', { 7: [{ user: { id: 2, username: 'Invité' } }], 8: [1] });
  let closed = 0;
  const Screen = load('features/planned/components/ManageParticipantsModal.tsx', {
    react: h.hooks, 'react-native': h.RN, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '@expo/vector-icons': { Ionicons: 'Icon' }, '../services/planned.service': {},
    '../../active_barathon/components/InviteFriendsModal': { InviteFriendsContent: () => null },
  }).default;
  const tree = h.render(() => Screen({ visible: true, barathon: { id: 42, name: 'Vendredi' }, currentUserId: 1,
    onClose: () => { closed++; }, onUpdated() {} }));
  const modal = find(tree, n => n.type === 'Modal');
  const button = find(tree, n => n.props.accessibilityLabel === 'Fermer');
  assert.equal(modal.props.onRequestClose, button.props.onPress);
  button.props.onPress();
  assert.equal(closed, 0);
  assert.equal(h.alerts[0][2][0].style, 'cancel');
  h.alerts[0][2][1].onPress(); assert.equal(closed, 1);
});

test('role setup accepts completion navigation from the server while blocking an unrelated back during submit', () => {
  let callback;
  const dispatched = [], h = harness();
  const { useUnsavedNavigation } = load('hooks/useUnsavedNavigation.ts', {
    'expo-router': {
      useNavigation: () => ({ dispatch: action => dispatched.push(action) }),
      useIsFocused: () => true,
      usePreventRemove: (_, cb) => { callback = cb; },
    },
    'react-native': h.RN,
  });
  useUnsavedNavigation(true, true, 'active-barathon');
  const completion = StackActions.replace('active-barathon', { barathonId: '42' });
  callback({ data: { action: completion } });
  assert.equal(dispatched[0], completion);
  assert.equal(h.alerts.length, 0);
  callback({ data: { action: StackActions.pop() } });
  assert.equal(dispatched.length, 1);
  assert.equal(h.alerts[0][0], 'Enregistrement en cours');
});

test('SDK 58 rejects partial RESET to home while native Expo Router replaceRootRoute succeeds without RESET', () => {
  const nav = stack([{ name: 'login' }, { name: 'register' }], true);
  const state = nav.getState();
  const warn = console.warn;
  try {
    console.warn = () => {};
    assert.equal(
      ExpoBaseRouter().getStateForAction(state, { type: 'RESET', payload: { index: 0, routes: [{ name: 'home' }] } }, {}),
      RouterActionHandling.Unhandled
    );
  } finally {
    console.warn = warn;
  }
  policy.replaceRootRoute(nav.router, { name: 'home' });
  assert.equal(nav.canGoBack(), false);
  assert.deepEqual(nav.getState().routes.map(r => r.name), ['home']);
  assert.equal(nav.actions.some(a => a.type === 'RESET'), false);

  policy.replaceRootRoute(nav.router, { name: 'login' });
  assert.equal(nav.canGoBack(), false);
  assert.deepEqual(nav.getState().routes.map(r => r.name), ['login']);
  assert.equal(nav.actions.some(a => a.type === 'RESET'), false);
});

test('direct invitation has a valid cold back path to login without a user session and without RESET', () => {
  const nav = stack([{ name: 'join/[code]', params: { code: 'RUSH' } }], true);
  const ui = layout(nav);
  ui.options().headerLeft().props.onPress();
  assert.equal(nav.getCurrentRoute().name, 'join/index');
  ui.options().headerLeft().props.onPress();
  assert.equal(nav.getCurrentRoute().name, 'login');
  assert.equal(nav.canGoBack(), false);
  assert.equal(nav.actions.some(a => a.type === 'RESET'), false);
});

test('index restores a persisted user session and sends an anonymous launch to login', async () => {
  for (const token of ['persisted-session', null]) {
    const h = harness('ios');
    const paths = [];
    const Index = load('app/index.tsx', {
      react: h.hooks, 'react-native': { ...h.RN, SafeAreaView: 'SafeAreaView' },
      'expo-router': { router: { replace: path => paths.push(path) } },
      '../lib/authStorage': { getAccessToken: async () => token },
    }).default;
    h.render(Index);
    h.effects[0]();
    await Promise.resolve();
    assert.deepEqual(paths, [token ? '/home' : '/login']);
  }
});

test('STABILITY-001: navigateAfterCreation clears creation wizard stack on SDK 58 without RESET', () => {
  const fromHome = stack([
    { name: 'home' },
    { name: 'create-barathon' },
    { name: 'create-barathon-map' },
    { name: 'create-barathon-recap' },
  ], true);
  policy.navigateAfterCreation(fromHome.router, fromHome.getState().routes[0].name);
  assert.deepEqual(fromHome.getState().routes.map(r => r.name), ['home', 'planned']);
  assert.equal(fromHome.actions.some(a => a.type === 'RESET'), false);

  const cold = stack([{ name: 'create-barathon-recap' }], true);
  policy.navigateAfterCreation(cold.router, cold.getState().routes[0].name);
  assert.deepEqual(cold.getState().routes.map(r => r.name), ['planned']);
  assert.equal(cold.actions.some(a => a.type === 'RESET'), false);
});

test('STABILITY-001: replaceRootRoute strips active-barathon stack on SDK 58 without RESET', () => {
  const nav = stack([
    { name: 'home' },
    { name: 'planned' },
    { name: 'start-barathon-roles' },
    { name: 'active-barathon', params: { barathonId: '33' } },
  ], true);
  const current = nav.getCurrentRoute();
  policy.replaceRootRoute(nav.router, { name: 'active-barathon', params: current.params });
  assert.deepEqual(nav.getState().routes.map(r => r.name), ['active-barathon']);
  assert.equal(nav.getCurrentRoute().params.barathonId, '33');
  assert.equal(nav.canGoBack(), false);
  assert.equal(nav.actions.some(a => a.type === 'RESET'), false);
});

test('STABILITY-001: mobile/src contains zero residual navigation.reset or CommonActions.reset calls', () => {
  const offenders = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
        const content = fs.readFileSync(full, 'utf8');
        if (/\b(?:navigation|CommonActions)\.reset\s*\(/.test(content)) {
          offenders.push(path.relative(src, full));
        }
      }
    }
  }
  walk(src);
  assert.deepEqual(offenders, []);
});
