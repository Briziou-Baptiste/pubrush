import type { StopTimerSnapshot } from "./stopTimer";

export type BarathonStatus =
  | "planned"
  | "started"
  | "completed"
  | "stopped"
  | "failed"
  | (string & {});

export const TERMINAL_BARATHON_STATUSES = new Set<string>([
  "completed",
  "stopped",
  "failed",
]);

export function isTerminalBarathonStatus(status?: string | null): boolean {
  if (!status) return false;
  return TERMINAL_BARATHON_STATUSES.has(status.toLowerCase());
}

export interface BarathonStop {
  id: number;
  barathon_id?: number;
  name: string;
  stop_type?: string;
  address?: string | null;
  latitude: number;
  longitude: number;
  stop_order: number;
  is_completed: boolean;
  completed_at?: string | null;
  entered_at?: string | null;
  left_at?: string | null;
  is_active?: boolean;
}

export interface BarathonPreviewByCode {
  id: number;
  name: string;
  join_code: string;
  status: BarathonStatus;
  start_datetime?: string | null;
  creator_username: string;
  stops_count: number;
  participants_count: number;
}

export interface BarathonParticipantSummary {
  id: number;
  role: string;
  user: {
    id: number;
    username: string;
    is_guest?: boolean;
  };
}

export interface BarathonDetail {
  created_by_user_id?: number;
  invitation_mode?: "open_code" | "manual_approval" | "closed";
  id: number;
  name: string;
  status: BarathonStatus;
  start_datetime?: string | null;
  end_datetime?: string | null;
  started_at?: string | null;
  ended_at?: string | null;
  has_started?: boolean;
  travel_time_between_bars_minutes?: number;
  max_time_in_bar_minutes?: number;
  join_code?: string | null;
  participants?: BarathonParticipantSummary[];
  stops: BarathonStop[];
  stop_timer?: StopTimerSnapshot | null;
}

export interface GuestSession {
  token: string;
  user_id: number;
  username: string;
  barathon_id: number;
  barathon_name: string;
  assigned_role?: string | null;
}

export interface FriendLocation {
  user_id: number;
  username: string;
  latitude: number;
  longitude: number;
  is_guest?: boolean;
  /** Server-reported age in seconds (additive backend contract, mobile-compatible). */
  age_seconds?: number;
  /** Server-reported ISO-8601 UTC timestamp of last location update. */
  updated_at?: string;
  /** Monotonic server clock at ingestion, in the same time domain as a correlated PONG. */
  recorded_at_server_mono_ms?: number;
  /** Conservative client monotonic timestamp corresponding to recording instant (RAM only). */
  recordedAtMonoMs?: number;
  /** Strict conservative monotonic expiration deadline (recordedAtMonoMs + 60_000; RAM only). */
  expiresAtMonoMs?: number;
  /** Legacy/standalone map display timestamp (RAM only). */
  receivedAt?: number;
}

export interface LocalGpsPosition {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  timestamp: number;
}

export type GpsTrackingStatus =
  | "idle"
  | "prompt"
  | "active"
  | "denied"
  | "unavailable"
  | "paused_background"
  | "stopped_terminal"
  | "error";

export type WsConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline"
  | "closed_terminal"
  | "revoked";

export type ReconcileReason =
  | "open"
  | "abnormal_close"
  | "close_1000"
  | "close_1008"
  | "foreground"
  | "online"
  | "manual"
  | "poll"
  | "started"
  | "event";

export type ReconcileOutcome = "active" | "terminal" | "revoked" | "network_error";

export type BarathonWSMessage =
  | { type: "BARATHON_STOP_TIMER_UPDATED"; barathon_id: number }
  | {
      type: "PONG";
      ping_id?: number | string;
      server_mono_ms?: number;
    }
  | {
      type: "BARATHON_STARTED";
      barathon_id?: number;
      timestamp?: string;
      payload?: {
        status?: string;
        started_by_user_id?: number;
      };
    }
  | {
      type: "BARATHON_NEXT_STEP";
      barathon_id?: number;
      timestamp?: string;
      payload?: {
        completed_stop_id?: number;
        next_stop_index?: number;
        next_stop_id?: number | null;
        user_id?: number;
      };
    }
  | {
      type: "BARATHON_STOP_COMPLETED";
      barathon_id?: number;
      timestamp?: string;
      payload?: {
        stop_id?: number;
        completed_stop_id?: number;
        next_stop_index?: number;
        next_stop_id?: number | null;
      };
    }
  | {
      type: "BARATHON_STOP_REPLACED";
      barathon_id?: number;
      timestamp?: string;
      payload?: {
        stop_id?: number;
        old_name?: string;
        new_name?: string;
        reason?: string;
        user_id?: number;
        username?: string;
        stops?: BarathonStop[];
      };
    }
  | {
      type: "BARATHON_STOP_ADDED";
      barathon_id?: number;
      timestamp?: string;
      payload?: {
        added_stop?: Partial<BarathonStop>;
        position?: string;
        user_id?: number;
        username?: string;
        stops?: BarathonStop[];
      };
    }
  | {
      type: "BARATHON_PARTICIPANT_JOINED";
      barathon_id?: number;
      timestamp?: string;
      payload?: {
        user?: {
          id: number;
          username: string;
          is_guest?: boolean;
        };
        participants_count?: number;
      };
    }
  | {
      type: "FRIEND_LOCATION_UPDATE";
      barathon_id?: number;
      payload?: FriendLocation;
    }
  | {
      type: "FRIENDS_LOCATIONS_SNAPSHOT";
      barathon_id?: number;
      payload?: {
        locations?: FriendLocation[];
      };
    }
  | {
      type: "FRIEND_LOCATION_EXPIRED";
      barathon_id?: number;
      payload?: {
        user_id?: number;
      };
    }
  | {
      type: "BARATHON_STOPPED" | "BARATHON_FINISHED";
      barathon_id?: number;
      timestamp?: string;
      payload?: {
        status?: string;
        stopped_by_user_id?: number;
      };
    }
  | {
      type: "PHOTO_MYSTERY_UPDATE";
      barathon_id?: number;
      payload?: Record<string, unknown>;
    };

export interface RouteBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  centerLat: number;
  centerLng: number;
}

export function normalizeJoinCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function sortStops(stops: BarathonStop[]): BarathonStop[] {
  return [...stops].sort((a, b) => (a.stop_order ?? 0) - (b.stop_order ?? 0));
}

export function applyNextStepToStops(
  stops: BarathonStop[],
  completedStopId?: number | null
): BarathonStop[] {
  if (!completedStopId) return stops;
  return stops.map((stop) =>
    stop.id === completedStopId ? { ...stop, is_completed: true } : stop
  );
}

export function findCurrentStop(stops: BarathonStop[]): BarathonStop | null {
  const ordered = sortStops(stops);
  return (
    ordered.find((s) => s.is_active && !s.is_completed) ||
    ordered.find((s) => !s.is_completed) ||
    null
  );
}

/**
 * Verifies whether an incremental step-completion WS event can be applied
 * locally without missing prior events (earlier uncompleted stops, unknown
 * next_stop_id, index mismatch, or missed BARATHON_STARTED).
 */
export function isStepEventConsistentLocally(
  stops: BarathonStop[],
  payload:
    | {
        completed_stop_id?: number;
        stop_id?: number;
        next_stop_id?: number | null;
        next_stop_index?: number;
      }
    | undefined,
  previewStatus?: string | null
): boolean {
  if (previewStatus !== "started") {
    return false;
  }
  const completedId = payload?.completed_stop_id ?? payload?.stop_id;
  if (typeof completedId !== "number") {
    return false;
  }

  const ordered = sortStops(stops);
  const idx = ordered.findIndex((s) => s.id === completedId);
  if (idx < 0) {
    return false;
  }

  // Every preceding stop must already be completed; otherwise an earlier step was missed
  for (let i = 0; i < idx; i += 1) {
    if (!ordered[i].is_completed) {
      return false;
    }
  }

  const after = applyNextStepToStops(ordered, completedId);
  const nextStop = findCurrentStop(after);

  if (payload && "next_stop_id" in payload && payload.next_stop_id !== undefined) {
    if (payload.next_stop_id === null) {
      if (nextStop !== null) return false;
    } else if (typeof payload.next_stop_id === "number") {
      if (!nextStop || nextStop.id !== payload.next_stop_id) return false;
    }
  }

  if (typeof payload?.next_stop_index === "number") {
    const expectedIdx = nextStop
      ? after.findIndex((s) => s.id === nextStop.id)
      : after.length;
    if (expectedIdx !== payload.next_stop_index) {
      return false;
    }
  }

  return true;
}

export function isValidCoordinate(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Computes map tile viewport & maxBounds EXCLUSIVELY from barathon route stops.
 * Personal GPS coordinates and friend locations MUST NEVER influence map bounds
 * or third-party CARTO/OSM tile requests.
 */
export function computeRouteTileBounds(
  stops: BarathonStop[],
  paddingDegrees = 0.004
): RouteBounds | null {
  const valid = stops.filter((s) => isValidCoordinate(s.latitude, s.longitude));
  if (valid.length === 0) return null;

  let minLat = valid[0].latitude;
  let maxLat = valid[0].latitude;
  let minLng = valid[0].longitude;
  let maxLng = valid[0].longitude;

  for (let i = 1; i < valid.length; i += 1) {
    const s = valid[i];
    if (s.latitude < minLat) minLat = s.latitude;
    if (s.latitude > maxLat) maxLat = s.latitude;
    if (s.longitude < minLng) minLng = s.longitude;
    if (s.longitude > maxLng) maxLng = s.longitude;
  }

  const latSpan = maxLat - minLat;
  const lngSpan = maxLng - minLng;
  const latPad = Math.max(paddingDegrees, latSpan * 0.25);
  const lngPad = Math.max(paddingDegrees, lngSpan * 0.25);

  const paddedMinLat = Math.max(-85, minLat - latPad);
  const paddedMaxLat = Math.min(85, maxLat + latPad);
  const paddedMinLng = Math.max(-180, minLng - lngPad);
  const paddedMaxLng = Math.min(180, maxLng + lngPad);

  return {
    minLat: paddedMinLat,
    maxLat: paddedMaxLat,
    minLng: paddedMinLng,
    maxLng: paddedMaxLng,
    centerLat: (minLat + maxLat) / 2,
    centerLng: (minLng + maxLng) / 2,
  };
}

export function isCoordinateWithinRouteBounds(
  lat: number,
  lng: number,
  bounds: RouteBounds
): boolean {
  return (
    isValidCoordinate(lat, lng) &&
    lat >= bounds.minLat &&
    lat <= bounds.maxLat &&
    lng >= bounds.minLng &&
    lng <= bounds.maxLng
  );
}

/**
 * Haversine distance in meters between two WGS84 coordinates.
 */
export function approxDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/** Strict minimum time cap between GPS emissions, regardless of distance or GPS noise bursts. */
export const GPS_MIN_COOLDOWN_MS = 5_000;
/** Periodic freshness refresh interval when stationary (well within 60s server TTL). */
export const GPS_MIN_TRANSMIT_INTERVAL_MS = 15_000;
export const GPS_MIN_TRANSMIT_DISTANCE_METERS = 10;
/** Matches backend 60s GPS TTL so stale points are never artificially extended. */
export const FRIEND_LOCATION_STALE_MS = 60_000;
/** Maximum RTT accepted for a causal server-clock calibration probe (matches WS pong timeout). */
export const MAX_CALIBRATION_RTT_MS = 10_000;
/** Maximum duration a clock calibration remains valid without a fresh PONG refresh. */
export const MAX_CLOCK_SYNC_AGE_MS = 45_000;
/** Rate allowance of 1,000 ppm for each clock during a continuous foreground epoch. */
const CLOCK_RATE_ERROR = 0.001;
const SLOW_TO_FAST_CLOCK_RATE = (1 - CLOCK_RATE_ERROR) / (1 + CLOCK_RATE_ERROR);
/** Margin for browser clock quantization and normal timer/paint latency. */
const CLOCK_MARGIN_MS = 250;
const CLOCK_JUMP_THRESHOLD_MS = CLOCK_MARGIN_MS;

export interface ClockSample {
  reliable: boolean;
  monoMs: number;
  wallMs: number;
  clockDiscontinuity: boolean;
}

/**
 * Monotonic client time tracker for local GPS expiration deadlines.
 *
 * - Rejects missing, NaN, negative, or regressing `performance.now()` clocks (fail-closed).
 * - Ignores backward wall-clock steps (`Date.now()` set backwards) so deadlines never extend.
 * - Advances conservatively by `max(deltaMono, deltaWall)` across OS suspension so a frozen
 *   `performance.now()` during device sleep cannot under-count elapsed time.
 * - Flags any wall-vs-monotonic discontinuity so server-clock calibrations are immediately invalidated.
 */
export class MonotonicClockTracker {
  private readonly monoNowFn: () => number;
  private readonly wallNowFn: () => number;

  private reliable = true;
  private prevRawMono: number | null = null;
  private prevRawWall: number | null = null;
  private effectiveMonoMs = 0;
  private discontinuityCount = 0;

  constructor(options?: {
    monoNowFn?: () => number;
    wallNowFn?: () => number;
  }) {
    this.monoNowFn =
      options?.monoNowFn ??
      (() =>
        typeof performance !== "undefined" &&
        typeof performance.now === "function"
          ? performance.now()
          : Number.NaN);
    this.wallNowFn = options?.wallNowFn ?? (() => Date.now());
  }

  public getDiscontinuityCount(): number {
    return this.discontinuityCount;
  }

  public sample(): ClockSample {
    let rawMono = Number.NaN;
    let rawWall = Number.NaN;
    try {
      rawMono = this.monoNowFn();
      rawWall = this.wallNowFn();
    } catch {
      this.reliable = false;
      return {
        reliable: false,
        monoMs: Number.NaN,
        wallMs: Number.NaN,
        clockDiscontinuity: true,
      };
    }

    if (
      !this.reliable ||
      !Number.isFinite(rawMono) ||
      rawMono < 0 ||
      !Number.isFinite(rawWall)
    ) {
      this.reliable = false;
      return {
        reliable: false,
        monoMs: Number.NaN,
        wallMs: Number.NaN,
        clockDiscontinuity: true,
      };
    }

    if (this.prevRawMono === null || this.prevRawWall === null) {
      this.prevRawMono = rawMono;
      this.prevRawWall = rawWall;
      this.effectiveMonoMs = rawMono;
      return {
        reliable: true,
        monoMs: this.effectiveMonoMs,
        wallMs: rawWall,
        clockDiscontinuity: false,
      };
    }

    const deltaMono = rawMono - this.prevRawMono;
    if (deltaMono < 0) {
      // Non-monotonic reference -> fail-closed
      this.reliable = false;
      return {
        reliable: false,
        monoMs: Number.NaN,
        wallMs: Number.NaN,
        clockDiscontinuity: true,
      };
    }

    const deltaWall = rawWall - this.prevRawWall;
    const clockDiscontinuity =
      Math.abs(deltaWall - deltaMono) > CLOCK_JUMP_THRESHOLD_MS;
    if (clockDiscontinuity) {
      this.discontinuityCount += 1;
    }

    // Conservative monotonic progress across sleep even if raw monotonic clock froze,
    // while completely immune to backward wall-clock steps.
    const effectiveDelta = Math.max(deltaMono, deltaWall);
    this.effectiveMonoMs += effectiveDelta;
    this.prevRawMono = rawMono;
    this.prevRawWall = rawWall;

    return {
      reliable: true,
      monoMs: this.effectiveMonoMs,
      wallMs: rawWall,
      clockDiscontinuity,
    };
  }
}

export interface ServerClockCalibration {
  pingSentMonoMs: number;
  pongReceivedMonoMs: number;
  serverMonoMs: number;
}

export function calibrateServerClockFromProbe(
  pingSentMonoMs: number,
  pongReceivedMonoMs: number,
  serverMonoMs: number | undefined
): ServerClockCalibration | null {
  const rttMs = pongReceivedMonoMs - pingSentMonoMs;
  if (
    !Number.isFinite(pingSentMonoMs) || pingSentMonoMs < 0 ||
    !Number.isFinite(rttMs) || rttMs < 0 || rttMs > MAX_CALIBRATION_RTT_MS ||
    typeof serverMonoMs !== "number" || !Number.isFinite(serverMonoMs) || serverMonoMs < 0
  ) {
    return null;
  }
  return { pingSentMonoMs, pongReceivedMonoMs, serverMonoMs };
}

/** Both stamps must fit their probe intervals within the foreground clock rate bound. */
export function isSameLocationClockEpoch(
  previous: ServerClockCalibration,
  next: ServerClockCalibration
): boolean {
  const serverElapsed = next.serverMonoMs - previous.serverMonoMs;
  const minElapsed = (next.pingSentMonoMs - previous.pongReceivedMonoMs - CLOCK_MARGIN_MS)
    * SLOW_TO_FAST_CLOCK_RATE;
  const maxElapsed = (next.pongReceivedMonoMs - previous.pingSentMonoMs + CLOCK_MARGIN_MS)
    / SLOW_TO_FAST_CLOCK_RATE;
  return serverElapsed >= Math.max(0, minElapsed) && serverElapsed <= maxElapsed;
}

export interface ConservativeLocationTiming {
  recordedAtMonoMs: number;
  expiresAtMonoMs: number;
}

export function shouldTransmitLocation(
  prev: { latitude: number; longitude: number; timestamp: number } | null,
  next: { latitude: number; longitude: number },
  nowMs: number,
  minIntervalMs = GPS_MIN_TRANSMIT_INTERVAL_MS,
  minDistanceMeters = GPS_MIN_TRANSMIT_DISTANCE_METERS,
  minCooldownMs = GPS_MIN_COOLDOWN_MS
): boolean {
  if (!isValidCoordinate(next.latitude, next.longitude)) {
    return false;
  }
  if (!prev) {
    return true;
  }
  const elapsed = nowMs - prev.timestamp;
  // Strict hard rate cap independent of reported movement / GPS jitter
  if (elapsed < minCooldownMs) {
    return false;
  }
  if (elapsed >= minIntervalMs) {
    return true;
  }
  return (
    approxDistanceMeters(
      prev.latitude,
      prev.longitude,
      next.latitude,
      next.longitude
    ) >= minDistanceMeters
  );
}

/**
 * The server stamped its PONG after our PING was sent. Use the send time as the
 * earliest possible instant of that stamp, accounting for the entire unknown
 * transit. Only use the probe in its foreground epoch and at/after PONG receipt.
 */
export function computeConservativeFriendDeadline(
  loc: FriendLocation,
  monoNowMs: number,
  clockSync: ServerClockCalibration | null
): ConservativeLocationTiming | null {
  const recorded = loc.recorded_at_server_mono_ms;
  if (
    !clockSync || !Number.isFinite(monoNowMs) ||
    typeof recorded !== "number" || !Number.isFinite(recorded) || recorded < 0
  ) {
    return null;
  }

  const sincePong = monoNowMs - clockSync.pongReceivedMonoMs;
  if (sincePong < 0 || sincePong > MAX_CLOCK_SYNC_AGE_MS) return null;

  const sincePing = monoNowMs - clockSync.pingSentMonoMs;
  const sinceServerPong = recorded - clockSync.serverMonoMs;
  if (sinceServerPong > (sincePing + CLOCK_MARGIN_MS) / SLOW_TO_FAST_CLOCK_RATE) return null;

  // First reach the TTL on the slowest server clock. Then convert the remaining
  // distance after the PONG to the shortest duration on the client clock.
  const serverRemaining = sinceServerPong + FRIEND_LOCATION_STALE_MS * (1 - CLOCK_RATE_ERROR);
  if (serverRemaining <= 0) return null;
  const expiresAtMonoMs =
    clockSync.pingSentMonoMs + serverRemaining * SLOW_TO_FAST_CLOCK_RATE - CLOCK_MARGIN_MS;
  if (monoNowMs >= expiresAtMonoMs) return null;

  return { expiresAtMonoMs, recordedAtMonoMs: expiresAtMonoMs - FRIEND_LOCATION_STALE_MS };
}

export function getFriendExpiryMonoMs(
  loc: FriendLocation,
  maxAgeMs = FRIEND_LOCATION_STALE_MS
): number | null {
  if (
    typeof loc.expiresAtMonoMs === "number" &&
    Number.isFinite(loc.expiresAtMonoMs)
  ) {
    return loc.expiresAtMonoMs;
  }
  if (
    typeof loc.recordedAtMonoMs === "number" &&
    Number.isFinite(loc.recordedAtMonoMs)
  ) {
    return loc.recordedAtMonoMs + maxAgeMs;
  }
  return null;
}

/**
 * Returns the monotonic delay in ms until the earliest friend location expires,
 * allowing exact deadline pruning instead of waiting for a coarse interval tick.
 */
export function getNextFriendExpiryDelayMs(
  locations: Record<number, FriendLocation>,
  monoNowMs: number,
  maxAgeMs = FRIEND_LOCATION_STALE_MS
): number | null {
  const entries = Object.values(locations);
  if (entries.length === 0) return null;
  if (!Number.isFinite(monoNowMs)) return 0;

  let earliestRemainingMs: number | null = null;
  for (const loc of entries) {
    const expiryMono = getFriendExpiryMonoMs(loc, maxAgeMs);
    const remainingMs =
      expiryMono === null ? 0 : Math.max(0, expiryMono - monoNowMs);
    if (earliestRemainingMs === null || remainingMs < earliestRemainingMs) {
      earliestRemainingMs = remainingMs;
    }
  }
  return earliestRemainingMs;
}

/**
 * Explicitly whitelist only guest identity fields for storage.
 * Guarantees no GPS coordinates or extraneous data are ever persisted.
 */
export function sanitizeGuestSessionForStorage(session: GuestSession): GuestSession {
  return {
    token: session.token,
    user_id: session.user_id,
    username: session.username,
    barathon_id: session.barathon_id,
    barathon_name: session.barathon_name,
    assigned_role: session.assigned_role ?? null,
  };
}

export function pruneStaleFriendLocations(
  locations: Record<number, FriendLocation>,
  monoNowMs: number,
  maxAgeMs = FRIEND_LOCATION_STALE_MS
): Record<number, FriendLocation> {
  const entries = Object.entries(locations);
  if (entries.length === 0) return locations;
  if (!Number.isFinite(monoNowMs)) {
    // Unreliable monotonic clock -> clear positions whose freshness cannot be guaranteed
    return {};
  }

  let changed = false;
  const next: Record<number, FriendLocation> = {};
  for (const [key, loc] of entries) {
    const expiryMono = getFriendExpiryMonoMs(loc, maxAgeMs);
    if (expiryMono !== null && monoNowMs < expiryMono) {
      next[Number(key)] = loc;
    } else {
      changed = true;
    }
  }
  return changed ? next : locations;
}

export function formatRelativeFreshness(
  receivedAt: number | undefined,
  nowMs: number
): string {
  if (!receivedAt) return "En direct";
  const ageSec = Math.max(0, Math.floor((nowMs - receivedAt) / 1000));
  if (ageSec < 5) return "À l'instant";
  if (ageSec < 60) return `Il y a ${ageSec} s`;
  const mins = Math.floor(ageSec / 60);
  return `Il y a ${mins} min`;
}

export function getExternalDirectionsUrl(stop: BarathonStop): string {
  if (isValidCoordinate(stop.latitude, stop.longitude)) {
    const dest = `${stop.latitude},${stop.longitude}`;
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}&travelmode=walking`;
  }
  const query = encodeURIComponent(`${stop.name} ${stop.address || ""}`.trim());
  return `https://www.google.com/maps/search/?api=1&query=${query}`;
}
