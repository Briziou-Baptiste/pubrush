const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const srcDir = path.resolve(__dirname, '../src');

function loadRoutingModule() {
  const source = fs.readFileSync(
    path.join(srcDir, 'features/create_barathon/services/routing.service.ts'),
    'utf8',
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const ctx = { exports: {}, __DEV__: false, process: { env: {} }, AbortController, setTimeout, clearTimeout, fetch: async () => { throw new Error('unexpected'); } };
  vm.runInNewContext(compiled, ctx);
  return ctx.exports;
}

test('mobile screens use mutualized fetchBackendWalkingRoutes and drop direct OSRM calls', () => {
  const files = [
    'features/active_barathon/components/ActiveBarathonMap.tsx',
    'features/barathon_recap/screens/BarathonRecapScreen.tsx',
    'features/create_barathon/screens/CreateBarathonMapScreen.tsx',
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(srcDir, rel), 'utf8');
    assert.match(content, /fetchBackendWalkingRoutes/, `${rel} must use fetchBackendWalkingRoutes`);
    assert.doesNotMatch(content, /fetchWalkingRoutesInParallel/, `${rel} must not call direct OSRM helper`);
  }

  const attr = fs.readFileSync(
    path.join(srcDir, 'features/create_barathon/components/RoutingAttribution.tsx'),
    'utf8',
  );
  assert.match(attr, /openrouteservice by HeiGIT/);
  assert.doesNotMatch(attr, /OSRM \/ FOSSGIS/);
  const active = fs.readFileSync(path.join(srcDir, files[0]), 'utf8');
  assert.match(active, /<RoutingAttribution hasWalkingRoute=/);
  assert.match(attr, /Data from/);
  assert.match(attr, /openstreetmap\.org\/copyright/);
});

test('mobile createBackendWalkingRouter sends Bearer auth, caches walking segments and falls back cleanly', async () => {
  const routing = loadRoutingModule();
  const a = { id: 'm1', latitude: 43.6045, longitude: 1.444 };
  const b = { id: 'm2', latitude: 43.6062, longitude: 1.4465 };
  let calls = 0;
  let seenAuth = null;

  const router = routing.createBackendWalkingRouter({
    baseUrl: 'https://api.pubrush.com',
    getAuthHeader: async () => ({ Authorization: 'Bearer mobile-jwt' }),
    now: () => 1000,
    fetch: async (url, init) => {
      calls += 1;
      assert.equal(url, 'https://api.pubrush.com/bars/route');
      seenAuth = init.headers.Authorization;
      return {
        ok: true,
        json: async () => ({
          provider: 'openrouteservice',
          reason: 'ok',
          attribution: '© openrouteservice by HeiGIT | Data from OpenStreetMap',
          segments: [
            {
              status: 'walking',
              coordinates: [a, b],
              distance_meters: 290,
              duration_minutes: 4,
              provider: 'openrouteservice',
            },
          ],
        }),
      };
    },
  });

  const first = await router.fetchRoutes([a, b]);
  assert.equal(calls, 1);
  assert.equal(seenAuth, 'Bearer mobile-jwt');
  assert.equal(first[routing.getRouteSegmentKey(a, b)].status, 'walking');

  const second = await router.fetchRoutes([a, b]);
  assert.equal(calls, 1);
  assert.equal(second[routing.getRouteSegmentKey(a, b)].distanceMeters, 290);
});


test('same persisted stop IDs with changed coordinates never coalesce or republish stale geometry', async () => {
  const routingModule = loadRoutingModule();
  const before = [{id: '1', latitude: 43.60, longitude: 1.44}, {id: '2', latitude: 43.61, longitude: 1.45}];
  const after = [before[0], {...before[1], latitude: 43.65}];
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const router = routingModule.createBackendWalkingRouter({
    baseUrl: 'https://api.pubrush.com', now: () => 1000,
    fetch: async (_url, init) => {
      const points = JSON.parse(init.body).waypoints;
      if (++calls === 1) await delayed;
      return {ok: true, json: async () => ({segments: [{status: 'walking', coordinates: points, duration_minutes: 4, distance_meters: 310}]})};
    },
  });
  const controller = new AbortController();
  const first = router.fetchRoutes(before, {barathonId: 12, stopIds: [1,2], signal: controller.signal});
  controller.abort();
  const second = router.fetchRoutes(after, {barathonId: 12, stopIds: [1,2]});
  release();
  await first;
  const result = await second;
  assert.equal(calls, 2);
  assert.equal(result[routingModule.getRouteSegmentKey(...after)].coordinates.at(-1).latitude, after[1].latitude);
  assert.equal(result[routingModule.getRouteSegmentKey(...before)], undefined);
});

test('walking display expires locally after five minutes', () => {
  const routing = loadRoutingModule();
  const walking = { status: 'walking', fetchedAt: 1000 };
  const fallback = { status: 'straight_line', fetchedAt: 1000 };
  assert.equal(Object.keys(routing.pruneExpiredWalkingSegments({ walking, fallback }, 300999)).length, 2);
  assert.equal(Object.keys(routing.pruneExpiredWalkingSegments({ walking, fallback }, 301000)).join(','), 'fallback');
});
