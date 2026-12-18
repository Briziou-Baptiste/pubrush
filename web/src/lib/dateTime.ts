/**
 * Shared local/UTC date utilities for PubRush web.
 * Naive API timestamps (without timezone suffix) are treated as UTC, matching mobile.
 * Supports exact UTC instant preservation, DST ambiguous/nonexistent wall-time detection,
 * and strict validation without silent shifting.
 */

export type WallTimeParts = {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
};

export type WallTimeResolution =
  | { status: "valid"; instant: Date; matches: Date[] }
  | { status: "ambiguous"; matches: Date[] }
  | { status: "nonexistent"; matches: [] };

const TZ_SUFFIX_RE = /[zZ]|[+-]\d{2}:?\d{2}$/;
const LOCAL_WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

export function parseApiDate(value?: string | null): Date | null {
  if (!value) return null;
  const normalized = TZ_SUFFIX_RE.test(value) ? value : `${value}Z`;
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function formatFrDateTime(value?: string | null): string {
  const date = parseApiDate(value);
  if (!date) return "Date à confirmer";
  return date.toLocaleString("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function getLocalParts(date: Date): WallTimeParts {
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
  };
}

export function formatWallTime(parts: WallTimeParts): string {
  return (
    `${String(parts.year).padStart(4, "0")}-` +
    `${String(parts.month).padStart(2, "0")}-` +
    `${String(parts.day).padStart(2, "0")}T` +
    `${String(parts.hour).padStart(2, "0")}:` +
    `${String(parts.minute).padStart(2, "0")}`
  );
}

export function parseWallTimeString(value: string): WallTimeParts | null {
  const match = LOCAL_WALL_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { year, month, day, hour, minute };
}

/**
 * Formats a Date's local UTC offset, e.g. "UTC+02:00" or "UTC-05:00".
 */
export function formatUtcOffset(date: Date): string {
  const totalMinutes = -date.getTimezoneOffset();
  const sign = totalMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(totalMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `UTC${sign}${hh}:${mm}`;
}

/**
 * Resolves a local wall-clock timestamp to all matching UTC instants in the active runtime timezone.
 * - 1 match: unambiguous valid local time.
 * - 2+ matches: ambiguous local time (fall-back DST transition).
 * - 0 matches: nonexistent local time (spring-forward DST gap).
 */
export function resolveLocalWallTime(parts: WallTimeParts): WallTimeResolution {
  const approx = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0);
  const probeOffsets = new Set<number>();
  for (const deltaHours of [-24, -12, -6, 0, 6, 12, 24]) {
    probeOffsets.add(new Date(approx + deltaHours * 3_600_000).getTimezoneOffset());
  }

  const seenMs = new Set<number>();
  const matches: Date[] = [];

  for (const offsetMinutes of probeOffsets) {
    const candidateMs = approx + offsetMinutes * 60_000;
    if (seenMs.has(candidateMs)) continue;
    const candidate = new Date(candidateMs);
    const actual = getLocalParts(candidate);
    if (
      actual.year === parts.year &&
      actual.month === parts.month &&
      actual.day === parts.day &&
      actual.hour === parts.hour &&
      actual.minute === parts.minute
    ) {
      seenMs.add(candidateMs);
      matches.push(candidate);
    }
  }

  matches.sort((a, b) => a.getTime() - b.getTime());

  if (matches.length === 0) return { status: "nonexistent", matches: [] };
  if (matches.length === 1) return { status: "valid", instant: matches[0], matches };
  return { status: "ambiguous", matches };
}

/**
 * Preserves the exact UTC instant as an ISO string for editing in DateTimePicker.
 * This ensures re-saving an unchanged timestamp (including the second DST fall-back occurrence)
 * never shifts the instant.
 */
export function formatLocalInputValue(value?: string | null): string {
  const date = parseApiDate(value);
  return date ? date.toISOString() : "";
}

export function toLocalDateTimeValue(date: Date): string {
  return formatWallTime(getLocalParts(date));
}

export function parseLocalDateTimeValue(value: string): Date | undefined {
  if (!value) return undefined;
  if (TZ_SUFFIX_RE.test(value)) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : undefined;
  }
  const parts = parseWallTimeString(value);
  if (!parts) return undefined;
  const resolved = resolveLocalWallTime(parts);
  if (resolved.status === "valid") return resolved.instant;
  return undefined;
}

/**
 * Extracts local wall-clock parts from either an exact UTC ISO string or a local wall string.
 */
export function extractWallTimeParts(value: string): WallTimeParts | null {
  if (!value) return null;
  if (TZ_SUFFIX_RE.test(value)) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? getLocalParts(date) : null;
  }
  return parseWallTimeString(value);
}

/**
 * Evaluates the current picker value against DST rules.
 */
export function inspectPickerValue(value: string): {
  parts: WallTimeParts | null;
  resolution: WallTimeResolution | null;
  exactInstant: Date | null;
} {
  if (!value) return { parts: null, resolution: null, exactInstant: null };
  if (TZ_SUFFIX_RE.test(value)) {
    const exact = new Date(value);
    if (!Number.isFinite(exact.getTime())) return { parts: null, resolution: null, exactInstant: null };
    const parts = getLocalParts(exact);
    return { parts, resolution: resolveLocalWallTime(parts), exactInstant: exact };
  }
  const parts = parseWallTimeString(value);
  if (!parts) return { parts: null, resolution: null, exactInstant: null };
  const resolution = resolveLocalWallTime(parts);
  return {
    parts,
    resolution,
    exactInstant: resolution.status === "valid" ? resolution.instant : null,
  };
}

/**
 * Converts a picker value (UTC ISO or local wall string) into a UTC ISO string for API submission.
 * Throws explicit French errors for nonexistent or ambiguous local times without an explicit offset.
 */
export function localInputToUtcIso(value: string): string {
  if (!value) throw new Error("Choisis une date et une heure de début.");
  if (TZ_SUFFIX_RE.test(value)) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) throw new Error("Date invalide.");
    return date.toISOString();
  }
  const parts = parseWallTimeString(value);
  if (!parts) throw new Error("Date invalide.");
  const resolved = resolveLocalWallTime(parts);
  if (resolved.status === "nonexistent") {
    throw new Error("Cette heure locale n’existe pas (passage à l’heure d’été). Choisis un autre horaire.");
  }
  if (resolved.status === "ambiguous") {
    throw new Error("Cette heure locale est ambiguë (passage à l’heure d’hiver). Précise quelle occurrence choisir.");
  }
  return resolved.instant.toISOString();
}
