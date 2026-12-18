/**
 * Shared local/UTC date utilities for PubRush web.
 * Naive API timestamps (without timezone suffix) are treated as UTC, matching mobile.
 */
export function parseApiDate(value?: string | null): Date | null {
  if (!value) return null;
  const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`;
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

export function formatLocalInputValue(value?: string | null): string {
  const date = parseApiDate(value);
  if (!date) return "";
  return toLocalDateTimeValue(date);
}

export function toLocalDateTimeValue(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

export function parseLocalDateTimeValue(value: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

export function localInputToUtcIso(value: string): string {
  const date = parseLocalDateTimeValue(value);
  if (!date) throw new Error("Date invalide");
  return date.toISOString();
}
