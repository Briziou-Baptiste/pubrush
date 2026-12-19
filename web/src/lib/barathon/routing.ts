export type LatLng = { latitude: number; longitude: number };
export type RoutePoint = LatLng & { id: string; stopType?: string };

export type RouteSegment = {
  status: "walking" | "straight_line" | "unavailable";
  coordinates: LatLng[];
  durationMinutes: number | null;
  distanceMeters: number | null;
  requestKey: string;
  fetchedAt: number;
};

export type RouteSummary = {
  totalDistanceMeters: number;
  totalDurationMinutes: number;
  walkingCount: number;
  straightLineCount: number;
  unavailableCount: number;
  isPartial: boolean;
  mode: "walking" | "estimated" | "mixed" | "unavailable" | "empty";
};

// Pedestrian graph prefix (reused from mobile routing.service.ts).
export const WALKING_BASE_URL = "https://routing.openstreetmap.de/routed-foot";

// Off by default in production to respect OSRM/FOSSGIS public demo usage limits.
export const WALKING_ROUTING_ENABLED =
  typeof process !== "undefined" &&
  process.env.NEXT_PUBLIC_WALKING_ROUTING_ENABLED === "true";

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
  const rad = (value: number) => (value * Math.PI) / 180;
  const a =
    Math.sin(rad(to.latitude - from.latitude) / 2) ** 2 +
    Math.cos(rad(from.latitude)) *
      Math.cos(rad(to.latitude)) *
      Math.sin(rad(to.longitude - from.longitude) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function getStraightLineWalkingMinutes(from: LatLng, to: LatLng): number {
  return Math.max(1, Math.round((getHaversineDistanceKm(from, to) / 4.8) * 60));
}

const validPoint = (point: LatLng) =>
  Number.isFinite(point.latitude) &&
  Number.isFinite(point.longitude) &&
  Math.abs(point.latitude) <= 90 &&
  Math.abs(point.longitude) <= 180;

const validMetric = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function normalizeVenueName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

export function isSameVenue(
  a: LatLng & { name: string },
  b: LatLng & { name: string },
): boolean {
  return (
    normalizeVenueName(a.name) === normalizeVenueName(b.name) &&
    getHaversineDistanceKm(a, b) * 1000 <= 10
  );
}

export function getVenueKey(venue: LatLng & { name: string }): string {
  return `${normalizeVenueName(venue.name)}:${venue.latitude.toFixed(5)}:${venue.longitude.toFixed(5)}`;
}

export function formatDistance(meters: number | null | undefined): string {
  if (meters == null || !Number.isFinite(meters) || meters < 0) return "—";
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(meters < 10_000 ? 1 : 0).replace(".", ",")} km`;
}

export function formatWalkingMinutes(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return "—";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m > 0 ? `${h} h ${String(m).padStart(2, "0")}` : `${h} h`;
}

export function buildStraightLineSegment(from: LatLng, to: LatLng, now = Date.now()): RouteSegment {
  const requestKey = getRouteRequestKey(from, to);
  if (!validPoint(from) || !validPoint(to)) {
    return {
      status: "unavailable",
      coordinates: [],
      durationMinutes: null,
      distanceMeters: null,
      requestKey,
      fetchedAt: now,
    };
  }
  const distanceMeters = Math.round(getHaversineDistanceKm(from, to) * 1000);
  return {
    status: "straight_line",
    coordinates: [from, to],
    durationMinutes: getStraightLineWalkingMinutes(from, to),
    distanceMeters,
    requestKey,
    fetchedAt: now,
  };
}

export function summarizeRoute(segments: RouteSegment[]): RouteSummary {
  if (segments.length === 0) {
    return {
      totalDistanceMeters: 0,
      totalDurationMinutes: 0,
      walkingCount: 0,
      straightLineCount: 0,
      unavailableCount: 0,
      isPartial: false,
      mode: "empty",
    };
  }
  let totalDistanceMeters = 0;
  let totalDurationMinutes = 0;
  let walkingCount = 0;
  let straightLineCount = 0;
  let unavailableCount = 0;

  for (const seg of segments) {
    if (seg.status === "walking") walkingCount += 1;
    else if (seg.status === "straight_line") straightLineCount += 1;
    else unavailableCount += 1;

    if (seg.distanceMeters != null && Number.isFinite(seg.distanceMeters)) {
      totalDistanceMeters += seg.distanceMeters;
    }
    if (seg.durationMinutes != null && Number.isFinite(seg.durationMinutes)) {
      totalDurationMinutes += seg.durationMinutes;
    }
  }

  let mode: RouteSummary["mode"] = "unavailable";
  if (walkingCount === segments.length) mode = "walking";
  else if (straightLineCount > 0 && walkingCount === 0 && unavailableCount === 0) mode = "estimated";
  else if (walkingCount > 0 || straightLineCount > 0) mode = "mixed";

  const isPartial = unavailableCount > 0 && (walkingCount > 0 || straightLineCount > 0);

  return {
    totalDistanceMeters,
    totalDurationMinutes,
    walkingCount,
    straightLineCount,
    unavailableCount,
    isPartial,
    mode,
  };
}

// Reused from mobile routing.service.ts with deterministic deps for testing.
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
    const fallback = (status: RouteSegment["status"]): RouteSegment =>
      status === "straight_line"
        ? buildStraightLineSegment(from, to, deps.now())
        : {
            status,
            requestKey,
            fetchedAt: deps.now(),
            durationMinutes: null,
            distanceMeters: null,
            coordinates: [],
          };

    if (!validPoint(from) || !validPoint(to)) return fallback("unavailable");
    if (!deps.enabled) return fallback("straight_line");

    const cached = cache.get(requestKey);
    if (cached && deps.now() - cached.fetchedAt < CACHE_TTL_MS) return cached;
    cache.delete(requestKey);

    await deps.sleep(Math.max(0, REQUEST_INTERVAL_MS - (deps.now() - lastStarted)));
    lastStarted = deps.now();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const coords = `${from.longitude},${from.latitude};${to.longitude},${to.latitude}`;
      const response = await deps.fetch(
        `${WALKING_BASE_URL}/route/v1/foot/${coords}?overview=simplified&geometries=geojson&radiuses=75;75`,
        {
          signal: controller.signal,
          referrerPolicy: "no-referrer",
        },
      );
      const data = await response.json();
      if (data.code === "NoRoute" || data.code === "NoSegment") return fallback("unavailable");
      if (!response.ok || data.code !== "Ok") return fallback("straight_line");

      const route = data.routes?.[0];
      const rawCoords = route?.geometry?.coordinates;
      if (
        !validMetric(route?.duration) ||
        !validMetric(route?.distance) ||
        route?.geometry?.type !== "LineString" ||
        !Array.isArray(rawCoords) ||
        rawCoords.length < 2 ||
        !rawCoords.every(
          (c: unknown) =>
            Array.isArray(c) &&
            c.length >= 2 &&
            validPoint({ longitude: c[0] as number, latitude: c[1] as number }),
        ) ||
        !Array.isArray(data.waypoints) ||
        data.waypoints.length !== 2 ||
        !data.waypoints.every(
          (w: { distance: unknown }) => validMetric(w?.distance) && w.distance <= 75,
        )
      ) {
        return fallback("straight_line");
      }

      const segment: RouteSegment = {
        status: "walking",
        requestKey,
        fetchedAt: deps.now(),
        coordinates: rawCoords.map(([longitude, latitude]: number[]) => ({
          latitude,
          longitude,
        })),
        durationMinutes: Math.max(1, Math.round(route.duration / 60)),
        distanceMeters: Math.round(route.distance),
      };
      if (cache.size >= CACHE_MAX_SIZE) cache.delete(cache.keys().next().value!);
      cache.set(requestKey, segment);
      return segment;
    } catch {
      return fallback("straight_line");
    } finally {
      clearTimeout(timer);
    }
  }

  function fetchRoute(from: LatLng, to: LatLng): Promise<RouteSegment> {
    const snapFrom = { latitude: Number(from.latitude), longitude: Number(from.longitude) };
    const snapTo = { latitude: Number(to.latitude), longitude: Number(to.longitude) };
    const key = getRouteRequestKey(snapFrom, snapTo);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;

    const task = queue.then(() => request(snapFrom, snapTo));
    queue = task.then(
      () => undefined,
      () => undefined,
    );
    pending.set(key, task);
    void task.finally(() => pending.delete(key));
    return task;
  }

  async function fetchRoutes(points: RoutePoint[]): Promise<Record<string, RouteSegment>> {
    const entries = await Promise.all(
      points.slice(0, -1).map(async (from, i) => {
        const to = points[i + 1];
        return [getRouteSegmentKey(from, to), await fetchRoute(from, to)] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  return { fetchRoute, fetchRoutes };
}

const defaultRouter = createWalkingRouter({
  enabled: WALKING_ROUTING_ENABLED,
  fetch: (...args) => fetch(...args),
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

export type BackendRouteSegment = {
  status: "walking" | "straight_line" | "unavailable";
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
  getHeaders?: () => Promise<Record<string, string>>;
  barathonId?: number;
  stopIds?: number[];
};

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(null);
      },
    );
  });
}

/**
 * Calls the mutualized backend endpoint `POST /api/bars/route` (openrouteservice + Haversine fallback).
 * Reuses a client-side per-segment cache so reordering or editing stops avoids redundant calls.
 * Never exposes any provider API key to the browser.
 * Coalesces identical in-flight requests WITHOUT coupling callers' AbortSignals or stop IDs.
 */
export function createBackendWalkingRouter(deps: {
  fetch: typeof fetch;
  now: () => number;
  endpoint?: string;
}) {
  const endpoint = deps.endpoint ?? "/api/bars/route";
  const cache = new Map<string, RouteSegment>();
  // Stores raw segment arrays keyed by normalized coordinate sequence or server barathon/stop refs.
  const pending = new Map<string, Promise<RouteSegment[] | null>>();

  async function fetchRoutes(
    points: RoutePoint[],
    options?: BackendRouteOptions | AbortSignal,
  ): Promise<Record<string, RouteSegment>> {
    if (points.length < 2) return {};

    const opts: BackendRouteOptions =
      options && "aborted" in options ? { signal: options } : options ?? {};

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
      if (cached && deps.now() - cached.fetchedAt < CACHE_TTL_MS) {
        out[segKey] = cached;
      } else {
        if (cached) cache.delete(cacheKey(from, to));
        hasMissing = true;
      }
    }

    if (!hasMissing) return out;
    if (opts.signal?.aborted) return out;

    const useServerRefs =
      typeof opts.barathonId === "number" &&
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

    let task = pending.get(batchKey);
    if (!task) {
      task = (async (): Promise<RouteSegment[] | null> => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30_000);
        try {
          const authHeaders = opts.getHeaders ? await opts.getHeaders() : {};
          const bodyPayload = useServerRefs
            ? { barathon_id: opts.barathonId, stop_ids: opts.stopIds, waypoints: waypointPayload }
            : { waypoints: waypointPayload };
          // Never bind caller 1's AbortSignal to a shared in-flight request.
          const response = await deps.fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...authHeaders },
            credentials: "same-origin",
            body: JSON.stringify(bodyPayload),
            signal: controller.signal,
          });
          if (!response.ok) return null;
          const data = (await response.json()) as BackendRouteResponse;
          if (!Array.isArray(data?.segments) || data.segments.length !== points.length - 1) {
            return null;
          }
          const now = deps.now();
          const parsed: RouteSegment[] = [];
          for (let i = 0; i < data.segments.length; i++) {
            const from = points[i];
            const to = points[i + 1];
            const raw = data.segments[i];
            const reqKey = getRouteRequestKey(from, to);
            const validStatus =
              raw.status === "walking" || raw.status === "straight_line" || raw.status === "unavailable"
                ? raw.status
                : "straight_line";
            const seg: RouteSegment =
              validStatus === "unavailable"
                ? {
                    status: "unavailable",
                    coordinates: [],
                    durationMinutes: null,
                    distanceMeters: null,
                    requestKey: reqKey,
                    fetchedAt: now,
                  }
                : {
                    status: validStatus,
                    coordinates:
                      Array.isArray(raw.coordinates) && raw.coordinates.length >= 2
                        ? raw.coordinates.map((c) => ({
                            latitude: Number(c.latitude),
                            longitude: Number(c.longitude),
                          }))
                        : [from, to],
                    durationMinutes: validMetric(raw.duration_minutes)
                      ? raw.duration_minutes
                      : getStraightLineWalkingMinutes(from, to),
                    distanceMeters: validMetric(raw.distance_meters)
                      ? raw.distance_meters
                      : Math.round(getHaversineDistanceKm(from, to) * 1000),
                    requestKey: reqKey,
                    fetchedAt: now,
                  };
            // Cache only real walking routes so temporary Haversine fallbacks can recover later.
            if (seg.status === "walking") {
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

    const resolved = await raceWithAbort(task, opts.signal);
    if (opts.signal?.aborted) return out;

    const now = deps.now();
    for (let i = 0; i < points.length - 1; i++) {
      const from = points[i];
      const to = points[i + 1];
      const segKey = getRouteSegmentKey(from, to);
      if (resolved && resolved[i]) {
        // Re-map onto THIS caller's stop IDs & request key.
        out[segKey] = {
          ...resolved[i],
          requestKey: getRouteRequestKey(from, to),
        };
      } else if (!out[segKey]) {
        out[segKey] = buildStraightLineSegment(from, to, now);
      }
    }
    return out;
  }

  return { fetchRoutes };
}

const defaultBackendRouter = createBackendWalkingRouter({
  fetch: (...args) => fetch(...args),
  now: Date.now,
});

export const fetchWalkingRoute = defaultRouter.fetchRoute;
export const fetchWalkingRoutes = (
  points: RoutePoint[],
  options?: BackendRouteOptions | AbortSignal,
) => defaultBackendRouter.fetchRoutes(points, options);

function totalRouteDistance(order: LatLng[]): number {
  let sum = 0;
  for (let i = 0; i < order.length - 1; i += 1) {
    sum += getHaversineDistanceKm(order[i], order[i + 1]);
  }
  return sum;
}

/**
 * Approximates stop order using straight-line distances (keeps first stop fixed).
 * Never degrades total distance according to the Haversine metric and preserves all stop properties.
 */
export function optimizeStopOrder<T extends LatLng>(stops: T[]): T[] {
  if (stops.length <= 2) return stops;

  const originalDistance = totalRouteDistance(stops);
  const n = stops.length;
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
  let candidate: T[];

  if (remainingIndices.length <= 8) {
    let bestIndices: number[] = remainingIndices;
    let minDistance = Infinity;

    const permute = (arr: number[], m: number[] = []) => {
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
    };

    permute(remainingIndices);
    candidate = [firstStop, ...bestIndices.map((idx) => stops[idx])];
  } else {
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

    candidate = resultIndices.map((idx) => stops[idx]);
  }

  return totalRouteDistance(candidate) < originalDistance - 1e-9 ? candidate : stops;
}
