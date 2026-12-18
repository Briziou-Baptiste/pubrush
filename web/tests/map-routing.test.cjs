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

test('optimizeStopOrder keeps first stop fixed and shortens zigzag route', () => {
  const stops = [
    { name: 'Start', latitude: 48.856, longitude: 2.35 },
    { name: 'Far', latitude: 48.87, longitude: 2.35 },
    { name: 'Near', latitude: 48.857, longitude: 2.351 },
  ];
  const opt = routing.optimizeStopOrder(stops);
  assert.equal(opt[0].name, 'Start');
  assert.equal(opt[1].name, 'Near');
  assert.equal(opt[2].name, 'Far');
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

test('citySearch distinguishes homonymous communes by geographic ID and administrative context', async () => {
  const res = await citySearch.searchCities('Saint-Denis', undefined, async () => ({
    ok: true,
    json: async () => ({
      features: [
        {
          geometry: { coordinates: [2.3574, 48.9362] },
          properties: {
            osm_id: 7444,
            osm_type: 'R',
            name: 'Saint-Denis',
            county: 'Seine-Saint-Denis',
            state: 'Île-de-France',
            country: 'France',
          },
        },
        {
          geometry: { coordinates: [55.4481, -20.8823] },
          properties: {
            osm_id: 1859502,
            osm_type: 'R',
            name: 'Saint-Denis',
            county: 'La Réunion',
            state: 'La Réunion',
            country: 'France',
          },
        },
      ],
    }),
  }));
  assert.equal(res.cities.length, 2);
  assert.notEqual(res.cities[0].id, res.cities[1].id);
  assert.notEqual(citySearch.formatCityContext(res.cities[0]), citySearch.formatCityContext(res.cities[1]));
});

test('createWalkingRouter handles disabled, walking, NoRoute, and network failure modes', async () => {
  const a = { latitude: 48.8566, longitude: 2.3522 };
  const b = { latitude: 48.859, longitude: 2.355 };

  // Disabled -> straight_line without calling fetch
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

  // Enabled + valid OSRM -> walking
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

  // NoRoute -> unavailable
  const noRouteRouter = routing.createWalkingRouter({
    enabled: true,
    fetch: async () => ({ ok: true, json: async () => ({ code: 'NoRoute' }) }),
    now: () => 1000,
    sleep: async () => {},
  });
  assert.equal((await noRouteRouter.fetchRoute(a, b)).status, 'unavailable');

  // Network error -> degraded straight_line fallback
  const errRouter = routing.createWalkingRouter({
    enabled: true,
    fetch: async () => { throw new Error('network down'); },
    now: () => 1000,
    sleep: async () => {},
  });
  assert.equal((await errRouter.fetchRoute(a, b)).status, 'straight_line');
});

test('citySearch falls back to curated French cities when Photon is unavailable', async () => {
  const res = await citySearch.searchCities('Lyon', undefined, async () => {
    throw new Error('offline');
  });
  assert.equal(res.degraded, true);
  assert.ok(res.cities.length >= 1);
  assert.equal(res.cities[0].name, 'Lyon');
  assert.equal(citySearch.isValidCity(res.cities[0]), true);
  assert.equal(citySearch.isValidCity({ name: 'Bad', latitude: NaN }), false);
});

test('citySearch parses Photon features and deduplicates against curated catalog', async () => {
  const res = await citySearch.searchCities('Paris', undefined, async () => ({
    ok: true,
    json: async () => ({
      features: [
        {
          geometry: { coordinates: [2.3522, 48.8566] },
          properties: { name: 'Paris', state: 'Île-de-France', country: 'France' },
        },
        {
          geometry: { coordinates: [-95.5555, 33.6609] },
          properties: { name: 'Paris', state: 'Texas', country: 'United States' },
        },
      ],
    }),
  }));
  assert.equal(res.degraded, false);
  assert.equal(res.cities.filter((c) => c.name === 'Paris' && c.country === 'France').length, 1);
  assert.ok(res.cities.some((c) => c.country === 'United States'));
});
