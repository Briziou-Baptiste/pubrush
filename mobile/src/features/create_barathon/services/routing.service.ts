export type LatLng = { latitude: number; longitude: number };
export type RoutePoint = LatLng & { id: string; stopType?: string };

export type RouteSegment = {
  status: 'walking' | 'straight_line' | 'unavailable';
  coordinates: LatLng[];
  durationMinutes: number | null;
  distanceMeters: number | null;
  requestKey: string;
  fetchedAt: number;
};

// This prefix selects a graph built with the pedestrian profile (the URL's /foot alone does not).
export const WALKING_BASE_URL = 'https://routing.openstreetmap.de/routed-foot';
export const WALKING_ROUTING_ENABLED = typeof __DEV__ !== 'undefined' && __DEV__ &&
  process.env.EXPO_PUBLIC_WALKING_ROUTING_ENABLED === 'true';
const CACHE_TTL_MS = 5 * 60_000;
export const ROUTE_REFRESH_MS = 60_000;
const CACHE_MAX_SIZE = 200;
const REQUEST_INTERVAL_MS = 1100;
const REQUEST_TIMEOUT_MS = 5000;

export function pruneExpiredWalkingSegments(segments: Record<string, RouteSegment>, now = Date.now()): Record<string, RouteSegment> {
  return Object.fromEntries(Object.entries(segments).filter(([, segment]) =>
    segment.status !== "walking" || now - segment.fetchedAt < CACHE_TTL_MS,
  ));
}

export function getRouteRequestKey(from: LatLng, to: LatLng): string {
  return `${WALKING_BASE_URL}:foot:${Number(from.latitude)},${Number(from.longitude)}->${Number(to.latitude)},${Number(to.longitude)}`;
}
export function getRouteSegmentKey(from: RoutePoint, to: RoutePoint): string {
  return `${from.id}->${to.id}:${getRouteRequestKey(from, to)}:${from.stopType ?? ""}:${to.stopType ?? ""}`;
}
export function getHaversineDistanceKm(from: LatLng, to: LatLng): number {
  const rad = (value: number) => value * Math.PI / 180;
  const a = Math.sin(rad(to.latitude - from.latitude) / 2) ** 2 +
    Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) *
    Math.sin(rad(to.longitude - from.longitude) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
}
export function getStraightLineWalkingMinutes(from: LatLng, to: LatLng): number {
  return Math.max(1, Math.round(getHaversineDistanceKm(from, to) / 4.8 * 60));
}
const validPoint = (point: LatLng) => Number.isFinite(point.latitude) &&
  Number.isFinite(point.longitude) && Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180;
const validMetric = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

// Dependencies make provider failures, expiry and the shared request queue deterministic in tests.
export function createWalkingRouter(deps: {
  enabled?: boolean;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}) {
  const cache = new Map<string, RouteSegment>();
  const pending = new Map<string, Promise<RouteSegment>>();
  let queue = Promise.resolve();
  let lastStarted = -Infinity;

  async function request(from: LatLng, to: LatLng): Promise<RouteSegment> {
    const requestKey = getRouteRequestKey(from, to);
    const result = (status: RouteSegment['status']): RouteSegment => ({
      status, requestKey, fetchedAt: deps.now(), durationMinutes: null,
      distanceMeters: status === 'straight_line' ? Math.round(getHaversineDistanceKm(from, to) * 1000) : null,
      coordinates: status === 'straight_line' ? [from, to] : [],
    });
    if (!validPoint(from) || !validPoint(to)) return result('unavailable');
    // Public demo terms restrict substantial commercial use. Enable only for an eligible context.
    if (!deps.enabled) return result('straight_line');
    const cached = cache.get(requestKey);
    if (cached && deps.now() - cached.fetchedAt < CACHE_TTL_MS) return cached;
    cache.delete(requestKey);
    await deps.sleep(Math.max(0, REQUEST_INTERVAL_MS - (deps.now() - lastStarted)));
    lastStarted = deps.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const coords = `${from.longitude},${from.latitude};${to.longitude},${to.latitude}`;
      const response = await deps.fetch(`${WALKING_BASE_URL}/route/v1/foot/${coords}?overview=simplified&geometries=geojson&radiuses=75;75`, {
        signal: controller.signal,
        headers: { 'User-Agent': 'PubRush/1.0 (+https://pubrush.com)' },
      });
      const data = await response.json();
      if (data.code === 'NoRoute' || data.code === 'NoSegment') return result('unavailable');
      if (!response.ok || data.code !== 'Ok') return result('straight_line');
      const route = data.routes?.[0];
      const rawCoords = route?.geometry?.coordinates;
      if (!validMetric(route?.duration) || !validMetric(route?.distance) ||
          route?.geometry?.type !== 'LineString' || !Array.isArray(rawCoords) || rawCoords.length < 2 ||
          !rawCoords.every((c: unknown) => Array.isArray(c) && c.length >= 2 && validPoint({ longitude: c[0], latitude: c[1] })) ||
          !Array.isArray(data.waypoints) || data.waypoints.length !== 2 ||
          !data.waypoints.every((w: { distance: unknown }) => validMetric(w?.distance) && w.distance <= 75)) {
        return result('straight_line');
      }
      const segment: RouteSegment = {
        ...result('walking'),
        coordinates: rawCoords.map(([longitude, latitude]: number[]) => ({ latitude, longitude })),
        durationMinutes: Math.max(1, Math.round(route.duration / 60)),
        distanceMeters: Math.round(route.distance),
      };
      if (cache.size >= CACHE_MAX_SIZE) cache.delete(cache.keys().next().value!);
      cache.set(requestKey, segment);
      return segment;
    } catch {
      return result('straight_line');
    } finally {
      clearTimeout(timer);
    }
  }

  function fetchRoute(from: LatLng, to: LatLng): Promise<RouteSegment> {
    // Snapshot inputs: an edit while waiting must not alter an in-flight request.
    from = { latitude: Number(from.latitude), longitude: Number(from.longitude) };
    to = { latitude: Number(to.latitude), longitude: Number(to.longitude) };
    const key = getRouteRequestKey(from, to);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    const task = queue.then(() => request(from, to));
    queue = task.then(() => undefined, () => undefined);
    pending.set(key, task);
    void task.finally(() => pending.delete(key));
    return task;
  }
  async function fetchRoutes(points: RoutePoint[]): Promise<Record<string, RouteSegment>> {
    const entries = await Promise.all(points.slice(0, -1).map(async (from, i) => {
      const to = points[i + 1];
      return [getRouteSegmentKey(from, to), await fetchRoute(from, to)] as const;
    }));
    return Object.fromEntries(entries);
  }
  return { fetchRoute, fetchRoutes };
}
const router = createWalkingRouter({
  // Release/OTA bundles must stay off even if an EAS environment accidentally carries the flag.
  enabled: WALKING_ROUTING_ENABLED,
  fetch: (...args) => fetch(...args), now: Date.now,
  sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
});
export const fetchWalkingRoute = router.fetchRoute;
// Kept name for callers; the shared queue spaces all network requests, including other screens.
export const fetchWalkingRoutesInParallel = router.fetchRoutes;

export function getRouteLabel(segment?: RouteSegment | null): string {
  if (!segment) return 'Calcul de l’itinéraire…';
  if (segment.status === 'unavailable') return 'Aucun itinéraire piéton trouvé';
  if (segment.status === 'straight_line') return `${segment.distanceMeters} m à vol d’oiseau`;
  return `Piéton calculé : ${segment.durationMinutes} min • ${segment.distanceMeters} m`;
}

/**
 * Returns the midpoint coordinate of a polyline for rendering duration pill badges.
 */
export function getRouteMidpoint(coordinates: LatLng[]): LatLng | null {
  if (!coordinates || coordinates.length === 0) return null;
  if (coordinates.length === 1) return coordinates[0];

  const middleIndex = Math.floor(coordinates.length / 2);
  return coordinates[middleIndex];
}

/**
 * Approximates stop order using straight-line distances, not a pedestrian travel matrix.
 * Keeps the first stop (the starting bar) fixed, and calculates the optimal sequence for the rest.
 */
export function optimizeStopOrder<T extends LatLng>(stops: T[]): T[] {
  if (stops.length <= 2) {
    return stops;
  }

  const n = stops.length;
  // Precompute N x N distance matrix so permutations perform instant array lookups (O(1))
  const distMatrix: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = getHaversineDistanceKm(stops[i], stops[j]);
      distMatrix[i][j] = d;
      distMatrix[j][i] = d;
    }
  }

  const firstStop = stops[0];
  const remainingIndices = Array.from({ length: n - 1 }, (_, k) => k + 1);

  // For up to 8 remaining stops (<= 40,320 permutations), use exact permutation search with matrix lookups
  if (remainingIndices.length <= 8) {
    let bestIndices: number[] = remainingIndices;
    let minDistance = Infinity;

    function permute(arr: number[], m: number[] = []) {
      if (arr.length === 0) {
        let totalDist = distMatrix[0][m[0]];
        for (let i = 0; i < m.length - 1; i++) {
          totalDist += distMatrix[m[i]][m[i + 1]];
        }
        if (totalDist < minDistance) {
          minDistance = totalDist;
          bestIndices = m;
        }
      } else {
        for (let i = 0; i < arr.length; i++) {
          const curr = arr.slice();
          const next = curr.splice(i, 1);
          permute(curr, m.concat(next));
        }
      }
    }

    permute(remainingIndices);
    return [firstStop, ...bestIndices.map((idx) => stops[idx])];
  }

  // Nearest neighbor heuristic for larger lists using distance matrix
  const unvisited = [...remainingIndices];
  const resultIndices = [0];
  let currentIdx = 0;

  while (unvisited.length > 0) {
    let nearestPos = 0;
    let nearestDist = Infinity;

    for (let i = 0; i < unvisited.length; i++) {
      const targetIdx = unvisited[i];
      const dist = distMatrix[currentIdx][targetIdx];
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestPos = i;
      }
    }

    currentIdx = unvisited.splice(nearestPos, 1)[0];
    resultIndices.push(currentIdx);
  }

  return resultIndices.map((idx) => stops[idx]);
}

export type BackendRouteSegment = {
  status: 'walking' | 'straight_line' | 'unavailable';
  coordinates: LatLng[];
  duration_minutes: number | null;
  distance_meters: number | null;
  provider: string;
};

export type BackendRouteResponse = {
  segments: BackendRouteSegment[];
  provider: string;
  reason: string;
  attribution: string | null;
};

export type BackendRouteOptions = {
  signal?: AbortSignal;
  barathonId?: number;
  stopIds?: number[];
};

/**
 * Shared client contract for the mutualized backend endpoint `POST /bars/route`
 * (openrouteservice + Haversine fallback). Keeps API keys strictly server-side.
 * Coalesces identical in-flight requests without coupling callers' AbortSignals or stop IDs.
 */
export function createBackendWalkingRouter(deps: {
  baseUrl: string;
  fetch: typeof fetch;
  getAuthHeader?: () => Promise<Record<string, string>>;
  now?: () => number;
}) {
  const nowFn = deps.now ?? Date.now;
  const cache = new Map<string, RouteSegment>();
  const pending = new Map<string, Promise<RouteSegment[] | null>>();
  const endpoint = `${deps.baseUrl.replace(/\/+$/, '')}/bars/route`;

  async function fetchRoutes(
    points: RoutePoint[],
    options?: BackendRouteOptions | AbortSignal,
  ): Promise<Record<string, RouteSegment>> {
    if (points.length < 2) return {};
    const opts: BackendRouteOptions =
      options && 'aborted' in options ? { signal: options } : options ?? {};

    // Snapshot coordinates before an asynchronous request and scope cache by route context/type.
    points = points.map(point => ({ ...point }));
    const cacheKey = (from: RoutePoint, to: RoutePoint) =>
      `${opts.barathonId ?? "draft"}:${opts.barathonId !== undefined ? `${from.id}->${to.id}` : ""}:${getRouteRequestKey(from, to)}:${from.stopType ?? ""}:${to.stopType ?? ""}`;
    const out: Record<string, RouteSegment> = {};
    let hasMissing = false;

    for (let i = 0; i < points.length - 1; i++) {
      const from = points[i];
      const to = points[i + 1];
      const segKey = getRouteSegmentKey(from, to);
      const cached = cache.get(cacheKey(from, to));
      if (cached && nowFn() - cached.fetchedAt < CACHE_TTL_MS) {
        out[segKey] = cached;
      } else {
        if (cached) cache.delete(cacheKey(from, to));
        hasMissing = true;
      }
    }

    if (!hasMissing || opts.signal?.aborted) return out;

    const useServerRefs =
      typeof opts.barathonId === 'number' &&
      Array.isArray(opts.stopIds) &&
      opts.stopIds.length === points.length;
    const waypointPayload = points.map(point => ({
      latitude: Number(point.latitude), longitude: Number(point.longitude), stop_type: point.stopType,
    }));
    const batchKey = JSON.stringify({
      barathon_id: useServerRefs ? opts.barathonId : undefined,
      stop_ids: useServerRefs ? opts.stopIds : undefined,
      waypoints: waypointPayload,
    });

    const buildFallback = (from: LatLng, to: LatLng): RouteSegment => ({
      status: 'straight_line',
      coordinates: [from, to],
      durationMinutes: getStraightLineWalkingMinutes(from, to),
      distanceMeters: Math.round(getHaversineDistanceKm(from, to) * 1000),
      requestKey: getRouteRequestKey(from, to),
      fetchedAt: nowFn(),
    });

    let task = pending.get(batchKey);
    if (!task) {
      task = (async (): Promise<RouteSegment[] | null> => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30_000);
        try {
          const authHeaders = deps.getAuthHeader ? await deps.getAuthHeader() : {};
          const bodyPayload = useServerRefs
            ? { barathon_id: opts.barathonId, stop_ids: opts.stopIds, waypoints: waypointPayload }
            : { waypoints: waypointPayload };
          // Never bind caller 1's AbortSignal to the shared in-flight request.
          const response = await deps.fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify(bodyPayload),
            signal: controller.signal,
          });
          if (!response.ok) return null;
          const data = (await response.json()) as BackendRouteResponse;
          if (!Array.isArray(data?.segments) || data.segments.length !== points.length - 1) {
            return null;
          }
          const ts = nowFn();
          const parsed: RouteSegment[] = [];
          for (let i = 0; i < data.segments.length; i++) {
            const from = points[i];
            const to = points[i + 1];
            const raw = data.segments[i];
            const reqKey = getRouteRequestKey(from, to);
            if (raw.status === 'unavailable') {
              parsed.push({
                status: 'unavailable',
                coordinates: [],
                durationMinutes: null,
                distanceMeters: null,
                requestKey: reqKey,
                fetchedAt: ts,
              });
              continue;
            }
            const status: RouteSegment['status'] = raw.status === 'walking' ? 'walking' : 'straight_line';
            const seg: RouteSegment = {
              status,
              coordinates: Array.isArray(raw.coordinates) && raw.coordinates.length >= 2
                ? raw.coordinates.map((c) => ({ latitude: Number(c.latitude), longitude: Number(c.longitude) }))
                : [from, to],
              durationMinutes: validMetric(raw.duration_minutes) ? raw.duration_minutes : getStraightLineWalkingMinutes(from, to),
              distanceMeters: validMetric(raw.distance_meters) ? raw.distance_meters : Math.round(getHaversineDistanceKm(from, to) * 1000),
              requestKey: reqKey,
              fetchedAt: ts,
            };
            if (status === 'walking') {
              if (cache.size >= CACHE_MAX_SIZE) cache.delete(cache.keys().next().value!);
              cache.set(cacheKey(from, to), seg);
            }
            parsed.push(seg);
          }
          return parsed;
        } catch {
          return null;
        } finally {
          clearTimeout(timeout);
        }
      })();
      pending.set(batchKey, task);
      void task.finally(() => {
        if (pending.get(batchKey) === task) pending.delete(batchKey);
      });
    }

    const resolved = await task;
    if (opts.signal?.aborted) return out;

    for (let i = 0; i < points.length - 1; i++) {
      const from = points[i];
      const to = points[i + 1];
      const segKey = getRouteSegmentKey(from, to);
      if (resolved && resolved[i]) {
        out[segKey] = {
          ...resolved[i],
          requestKey: getRouteRequestKey(from, to),
        };
      } else if (!out[segKey]) {
        out[segKey] = buildFallback(from, to);
      }
    }
    return out;
  }

  return { fetchRoutes };
}
