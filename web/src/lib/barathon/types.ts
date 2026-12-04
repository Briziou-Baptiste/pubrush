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
  /** Client-side monotonic reception timestamp (RAM only, never persisted). */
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
  | "event";

export type ReconcileOutcome = "active" | "terminal" | "revoked" | "network_error";

export type BarathonWSMessage =
  | {
      type: "PONG";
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

export const GPS_MIN_TRANSMIT_INTERVAL_MS = 8_000;
export const GPS_MIN_TRANSMIT_DISTANCE_METERS = 10;
export const FRIEND_LOCATION_STALE_MS = 65_000;

export function shouldTransmitLocation(
  prev: { latitude: number; longitude: number; timestamp: number } | null,
  next: { latitude: number; longitude: number },
  nowMs: number,
  minIntervalMs = GPS_MIN_TRANSMIT_INTERVAL_MS,
  minDistanceMeters = GPS_MIN_TRANSMIT_DISTANCE_METERS
): boolean {
  if (!isValidCoordinate(next.latitude, next.longitude)) {
    return false;
  }
  if (!prev) {
    return true;
  }
  if (nowMs - prev.timestamp >= minIntervalMs) {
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
  nowMs: number,
  maxAgeMs = FRIEND_LOCATION_STALE_MS
): Record<number, FriendLocation> {
  let changed = false;
  const next: Record<number, FriendLocation> = {};
  for (const [key, loc] of Object.entries(locations)) {
    const receivedAt = loc.receivedAt ?? nowMs;
    if (nowMs - receivedAt <= maxAgeMs) {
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
