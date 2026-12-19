const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('../../web/node_modules/typescript');

function loadTs(relPath) {
  const absPath = path.resolve(__dirname, '..', relPath);
  const mod = new Module(absPath, module);
  mod.filename = absPath;
  mod.paths = Module._nodeModulePaths(path.dirname(absPath));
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

const routing = loadTs('src/lib/barathon/routing.ts');
const citySearch = loadTs('src/lib/barathon/citySearch.ts');

test('isSameVenue deduplicates accents/case within 10m and keeps distant venues distinct', () => {
  const a = { name: 'Le Café du Coin', latitude: 48.8566, longitude: 2.3522 };
  const b = { name: 'le cafe du coin', latitude: 48.85663, longitude: 2.35222 };
  const c = { name: 'Le Café du Coin', latitude: 48.86, longitude: 2.36 };
  assert.equal(routing.isSameVenue(a, b), true);
  assert.equal(routing.isSameVenue(a, c), false);
});

test('optimizeStopOrder keeps first stop fixed, preserves properties, and never worsens distance', () => {
  const stops = [
    { name: 'Start', tag: 'alpha', latitude: 48.856, longitude: 2.35 },
    { name: 'Far', tag: 'beta', latitude: 48.87, longitude: 2.35 },
    { name: 'Near', tag: 'gamma', latitude: 48.857, longitude: 2.351 },
  ];
  const opt = routing.optimizeStopOrder(stops);
  assert.equal(opt[0].name, 'Start');
  assert.equal(opt[0].tag, 'alpha');
  assert.equal(opt[1].name, 'Near');
  assert.equal(opt[1].tag, 'gamma');
  assert.equal(opt[2].name, 'Far');
  assert.equal(opt[2].tag, 'beta');

  // Already optimal sequence is preserved without degradation.
  assert.deepEqual(routing.optimizeStopOrder(opt).map((s) => s.name), ['Start', 'Near', 'Far']);
});

test('summarizeRoute distinguishes walking, estimated, mixed, partial, and unavailable modes', () => {
  const walkSeg = {
    status: 'walking',
    coordinates: [],
    durationMinutes: 6,
    distanceMeters: 480,
    requestKey: 'a',
    fetchedAt: 0,
  };
  const estSeg = {
    status: 'straight_line',
    coordinates: [],
    durationMinutes: 4,
    distanceMeters: 300,
    requestKey: 'b',
    fetchedAt: 0,
  };
  const unavailSeg = {
    status: 'unavailable',
    coordinates: [],
    durationMinutes: null,
    distanceMeters: null,
    requestKey: 'c',
    fetchedAt: 0,
  };

  assert.equal(routing.summarizeRoute([]).mode, 'empty');
  assert.equal(routing.summarizeRoute([walkSeg]).mode, 'walking');
  assert.equal(routing.summarizeRoute([walkSeg]).isPartial, false);
  assert.equal(routing.summarizeRoute([estSeg]).mode, 'estimated');
  assert.equal(routing.summarizeRoute([estSeg]).isPartial, false);
  assert.equal(routing.summarizeRoute([walkSeg, estSeg]).mode, 'mixed');
  assert.equal(routing.summarizeRoute([walkSeg, estSeg]).isPartial, false);
  assert.equal(routing.summarizeRoute([walkSeg, estSeg]).totalDistanceMeters, 780);
  assert.equal(routing.summarizeRoute([walkSeg, estSeg]).totalDurationMinutes, 10);
  assert.equal(routing.summarizeRoute([walkSeg, unavailSeg]).isPartial, true);
  assert.equal(routing.summarizeRoute([walkSeg, unavailSeg]).unavailableCount, 1);
  assert.equal(routing.summarizeRoute([unavailSeg]).mode, 'unavailable');
  assert.equal(routing.summarizeRoute([unavailSeg]).isPartial, false);
});

test('mergeCityResults never collapses distinct OSM IDs even with identical administrative labels', () => {
  const remote = [
    { id: 'osm:R:7444', name: 'Saint-Denis', county: 'Seine-Saint-Denis', region: 'Île-de-France', country: 'France', latitude: 48.9362, longitude: 2.3574 },
    { id: 'osm:N:9999', name: 'Saint-Denis', county: 'Seine-Saint-Denis', region: 'Île-de-France', country: 'France', latitude: 48.937, longitude: 2.358 },
  ];
  const merged = citySearch.mergeCityResults(remote, [], 6);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map((c) => c.id), ['osm:R:7444', 'osm:N:9999']);
});

test('searchCities uses backend proxy /api/bars/cities and never calls Photon directly', async () => {
  const calledUrls = [];
  const res = await citySearch.searchCities('Saint-Denis', undefined, async (url) => {
    calledUrls.push(String(url));
    return {
      ok: true,
      json: async () => [
        { id: 'osm:R:7444', name: 'Saint-Denis', county: 'Seine-Saint-Denis', region: 'Île-de-France', country: 'France', latitude: 48.9362, longitude: 2.3574 },
        { id: 'osm:R:1859502', name: 'Saint-Denis', county: 'La Réunion', region: 'La Réunion', country: 'France', latitude: -20.8823, longitude: 55.4481 },
      ],
    };
  });
  assert.equal(calledUrls.length, 1);
  assert.ok(calledUrls[0].startsWith('/api/bars/cities?'));
  assert.ok(!calledUrls[0].includes('photon.komoot.io'));
  assert.equal(res.degraded, false);
  assert.equal(res.cities.length, 2);
  assert.notEqual(citySearch.formatCityContext(res.cities[0]), citySearch.formatCityContext(res.cities[1]));
});

test('searchCities falls back to curated French cities on proxy error or 429', async () => {
  const res429 = await citySearch.searchCities('Lyon', undefined, async () => ({ ok: false, status: 429 }));
  assert.equal(res429.degraded, true);
  assert.equal(res429.reason, 'rate_limited');
  assert.equal(res429.cities[0].name, 'Lyon');

  const resNet = await citySearch.searchCities('Lyon', undefined, async () => { throw new Error('offline'); });
  assert.equal(resNet.degraded, true);
  assert.equal(resNet.cities[0].name, 'Lyon');
  assert.equal(citySearch.isValidCity(resNet.cities[0]), true);
  assert.equal(citySearch.isValidCity({ name: 'Bad', latitude: NaN }), false);
});

test('createWalkingRouter handles disabled, walking, NoRoute, and network failure modes', async () => {
  const a = { latitude: 48.8566, longitude: 2.3522 };
  const b = { latitude: 48.859, longitude: 2.355 };

  let calls = 0;
  const disabledRouter = routing.createWalkingRouter({
    enabled: false,
    fetch: async () => { calls += 1; throw new Error('should not be called'); },
    now: () => 1000,
    sleep: async () => {},
  });
  const disabledSeg = await disabledRouter.fetchRoute(a, b);
  assert.equal(calls, 0);
  assert.equal(disabledSeg.status, 'straight_line');
  assert.ok(disabledSeg.distanceMeters > 0);
  assert.ok(disabledSeg.durationMinutes >= 1);

  const okRouter = routing.createWalkingRouter({
    enabled: true,
    fetch: async () => ({
      ok: true,
      json: async () => ({
        code: 'Ok',
        waypoints: [{ distance: 12 }, { distance: 18 }],
        routes: [{
          distance: 420,
          duration: 310,
          geometry: { type: 'LineString', coordinates: [[2.3522, 48.8566], [2.355, 48.859]] },
        }],
      }),
    }),
    now: () => 1000,
    sleep: async () => {},
  });
  const okSeg = await okRouter.fetchRoute(a, b);
  assert.equal(okSeg.status, 'walking');
  assert.equal(okSeg.distanceMeters, 420);
  assert.equal(okSeg.durationMinutes, 5);

  const noRouteRouter = routing.createWalkingRouter({
    enabled: true,
    fetch: async () => ({ ok: true, json: async () => ({ code: 'NoRoute' }) }),
    now: () => 1000,
    sleep: async () => {},
  });
  assert.equal((await noRouteRouter.fetchRoute(a, b)).status, 'unavailable');

  const errRouter = routing.createWalkingRouter({
    enabled: true,
    fetch: async () => { throw new Error('network down'); },
    now: () => 1000,
    sleep: async () => {},
  });
  assert.equal((await errRouter.fetchRoute(a, b)).status, 'straight_line');
});

test('createBackendWalkingRouter caches walking segments and falls back cleanly on errors', async () => {
  const a = { id: 'a', latitude: 43.6045, longitude: 1.444 };
  const b = { id: 'b', latitude: 43.6062, longitude: 1.4465 };
  const c = { id: 'c', latitude: 43.608, longitude: 1.4488 };
  let calls = 0;

  const router = routing.createBackendWalkingRouter({
    now: () => 1000,
    fetch: async () => {
      calls += 1;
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
              distance_meters: 310,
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
  assert.equal(first[routing.getRouteSegmentKey(a, b)].status, 'walking');
  assert.equal(first[routing.getRouteSegmentKey(a, b)].distanceMeters, 310);

  // Exact same pair reuses cache without issuing another network request.
  const second = await router.fetchRoutes([a, b]);
  assert.equal(calls, 1);
  assert.equal(second[routing.getRouteSegmentKey(a, b)].status, 'walking');

  // HTTP error falls back to Haversine straight_line cleanly.
  const failing = routing.createBackendWalkingRouter({
    now: () => 1000,
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  const fallback = await failing.fetchRoutes([b, c]);
  const seg = fallback[routing.getRouteSegmentKey(b, c)];
  assert.equal(seg.status, 'straight_line');
  assert.ok(seg.distanceMeters > 0);
  assert.ok(seg.durationMinutes >= 1);
});

test('createBackendWalkingRouter sends CSRF header, coalesces safely across distinct IDs and aborts', async () => {
  const a1 = { id: 'first-a', latitude: 43.6045, longitude: 1.444 };
  const b1 = { id: 'first-b', latitude: 43.6062, longitude: 1.4465 };
  const a2 = { id: 'second-a', latitude: 43.6045, longitude: 1.444 };
  const b2 = { id: 'second-b', latitude: 43.6062, longitude: 1.4465 };

  let release;
  let calls = 0;
  let seenHeaders = null;
  let seenBody = null;
  let boundSignal = 'unset';

  const router = routing.createBackendWalkingRouter({
    now: () => 1000,
    fetch: async (_url, init) => {
      calls += 1;
      seenHeaders = init.headers;
      seenBody = JSON.parse(init.body);
      boundSignal = init.signal;
      await new Promise((r) => { release = r; });
      return {
        ok: true,
        json: async () => ({
          provider: 'openrouteservice',
          reason: 'ok',
          attribution: '© openrouteservice by HeiGIT | Data from OpenStreetMap',
          segments: [
            {
              status: 'walking',
              coordinates: [a1, b1],
              distance_meters: 350,
              duration_minutes: 5,
              provider: 'openrouteservice',
            },
          ],
        }),
      };
    },
  });

  const c1 = new AbortController();
  const c2 = new AbortController();

  const p1 = router.fetchRoutes([a1, b1], {
    signal: c1.signal,
    getHeaders: async () => ({ 'X-CSRF-Token': 'csrf-123' }),
  });
  const p2 = router.fetchRoutes([a2, b2], {
    signal: c2.signal,
    getHeaders: async () => ({ 'X-CSRF-Token': 'csrf-123' }),
  });

  // Allow async getHeaders() to resolve and start the single in-flight fetch.
  await Promise.resolve();
  await Promise.resolve();
  c1.abort();
  release();

  const [res1, res2] = await Promise.all([p1, p2]);
  assert.equal(calls, 1);
  assert.equal(seenHeaders['X-CSRF-Token'], 'csrf-123');
  assert.notEqual(boundSignal, c1.signal);
  assert.notEqual(boundSignal, c2.signal);
  assert.equal(boundSignal.aborted, false);
  assert.equal(seenBody.waypoints.length, 2);
  assert.deepEqual(res1, {});
  assert.equal(res2[routing.getRouteSegmentKey(a2, b2)].status, 'walking');
  assert.equal(res2[routing.getRouteSegmentKey(a2, b2)].distanceMeters, 350);
});


test('same persisted stop IDs with changed coordinates never coalesce or republish stale geometry', async () => {
  const routingModule = routing;
  const before = [{id: '1', latitude: 43.60, longitude: 1.44}, {id: '2', latitude: 43.61, longitude: 1.45}];
  const after = [before[0], {...before[1], latitude: 43.65}];
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const router = routingModule.createBackendWalkingRouter({
    now: () => 1000,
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

test('walking display expires locally even when ORS is disabled during an open page', () => {
  const walking = { status: 'walking', fetchedAt: 1000 };
  const fallback = { status: 'straight_line', fetchedAt: 1000 };
  assert.deepEqual(routing.pruneExpiredWalkingSegments({ walking, fallback }, 300999), { walking, fallback });
  assert.deepEqual(routing.pruneExpiredWalkingSegments({ walking, fallback }, 301000), { fallback });
});
