export type CityOption = {
  id: string;
  name: string;
  county?: string;
  region?: string;
  country: string;
  latitude: number;
  longitude: number;
};

export type RadiusOption = {
  label: string;
  meters: number;
  maxTravelTimeMinutes: number;
};

export const RADIUS_OPTIONS: RadiusOption[] = [
  { label: "400 m", meters: 400, maxTravelTimeMinutes: 5 },
  { label: "800 m", meters: 800, maxTravelTimeMinutes: 10 },
  { label: "1,2 km", meters: 1200, maxTravelTimeMinutes: 15 },
  { label: "2 km", meters: 2000, maxTravelTimeMinutes: 25 },
];

export const DEFAULT_RADIUS_MINUTES = 10;

// Instant offline/degraded fallback catalog of major French cities.
export const POPULAR_CITIES: CityOption[] = [
  { id: "fr:paris:idf", name: "Paris", region: "Île-de-France", country: "France", latitude: 48.8566, longitude: 2.3522 },
  { id: "fr:lyon:ara", name: "Lyon", region: "Auvergne-Rhône-Alpes", country: "France", latitude: 45.764, longitude: 4.8357 },
  { id: "fr:marseille:paca", name: "Marseille", region: "Provence-Alpes-Côte d’Azur", country: "France", latitude: 43.2965, longitude: 5.3698 },
  { id: "fr:toulouse:occ", name: "Toulouse", region: "Occitanie", country: "France", latitude: 43.6047, longitude: 1.4442 },
  { id: "fr:bordeaux:naq", name: "Bordeaux", region: "Nouvelle-Aquitaine", country: "France", latitude: 44.8378, longitude: -0.5792 },
  { id: "fr:lille:hdf", name: "Lille", region: "Hauts-de-France", country: "France", latitude: 50.6292, longitude: 3.0573 },
  { id: "fr:nantes:pdl", name: "Nantes", region: "Pays de la Loire", country: "France", latitude: 47.2184, longitude: -1.5536 },
  { id: "fr:strasbourg:ges", name: "Strasbourg", region: "Grand Est", country: "France", latitude: 48.5734, longitude: 7.7521 },
  { id: "fr:montpellier:occ", name: "Montpellier", region: "Occitanie", country: "France", latitude: 43.6108, longitude: 3.8767 },
  { id: "fr:nice:paca", name: "Nice", region: "Provence-Alpes-Côte d’Azur", country: "France", latitude: 43.7102, longitude: 7.262 },
  { id: "fr:rennes:bre", name: "Rennes", region: "Bretagne", country: "France", latitude: 48.1173, longitude: -1.6778 },
  { id: "fr:grenoble:ara", name: "Grenoble", region: "Auvergne-Rhône-Alpes", country: "France", latitude: 45.1885, longitude: 5.7245 },
  { id: "fr:angers:pdl", name: "Angers", region: "Pays de la Loire", country: "France", latitude: 47.4784, longitude: -0.5632 },
  { id: "fr:dijon:bfc", name: "Dijon", region: "Bourgogne-Franche-Comté", country: "France", latitude: 47.322, longitude: 5.0415 },
  { id: "fr:reims:ges", name: "Reims", region: "Grand Est", country: "France", latitude: 49.2583, longitude: 4.0317 },
  { id: "fr:tours:cvl", name: "Tours", region: "Centre-Val de Loire", country: "France", latitude: 47.3941, longitude: 0.6848 },
];

export const PREFERRED_CITY_STORAGE_KEY = "pubrush:preferred-city:v1";

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

export function buildCityId(city: Pick<CityOption, "name" | "county" | "region" | "country" | "latitude" | "longitude">): string {
  return [
    normalizeText(city.name),
    normalizeText(city.county || ""),
    normalizeText(city.region || ""),
    normalizeText(city.country),
    city.latitude.toFixed(2),
    city.longitude.toFixed(2),
  ].join(":");
}

export function formatCityContext(city: Pick<CityOption, "county" | "region" | "country">): string {
  return [city.county, city.region, city.country].filter(Boolean).join(" · ");
}

export function isValidCity(value: unknown): value is CityOption {
  if (!value || typeof value !== "object") return false;
  const c = value as Partial<CityOption>;
  return (
    typeof c.name === "string" &&
    c.name.trim().length > 0 &&
    typeof c.country === "string" &&
    c.country.trim().length > 0 &&
    typeof c.latitude === "number" &&
    Number.isFinite(c.latitude) &&
    Math.abs(c.latitude) <= 90 &&
    typeof c.longitude === "number" &&
    Number.isFinite(c.longitude) &&
    Math.abs(c.longitude) <= 180
  );
}

/**
 * Reads the user's explicitly chosen city preference (never personal GPS).
 */
export function readPreferredCity(): CityOption | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PREFERRED_CITY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidCity(parsed)) return null;
    return {
      ...parsed,
      id: typeof parsed.id === "string" && parsed.id.trim() ? parsed.id : buildCityId(parsed),
    };
  } catch {
    return null;
  }
}

/**
 * Saves ONLY the user's explicitly chosen city preference (never personal GPS).
 */
export function writePreferredCity(city: CityOption | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!city) {
      window.localStorage.removeItem(PREFERRED_CITY_STORAGE_KEY);
      return;
    }
    if (!isValidCity(city)) return;
    window.localStorage.setItem(
      PREFERRED_CITY_STORAGE_KEY,
      JSON.stringify({
        id: city.id || buildCityId(city),
        name: city.name.trim(),
        county: city.county?.trim() || undefined,
        region: city.region?.trim() || undefined,
        country: city.country.trim(),
        latitude: city.latitude,
        longitude: city.longitude,
      }),
    );
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export function filterPopularCities(query: string, limit = 6): CityOption[] {
  const norm = normalizeText(query);
  if (!norm) return POPULAR_CITIES.slice(0, limit);
  const starts: CityOption[] = [];
  const contains: CityOption[] = [];
  for (const city of POPULAR_CITIES) {
    const name = normalizeText(city.name);
    if (name.startsWith(norm)) starts.push(city);
    else if (name.includes(norm) || normalizeText(city.region || "").includes(norm)) contains.push(city);
  }
  return [...starts, ...contains].slice(0, limit);
}

export type CitySearchResult = {
  cities: CityOption[];
  degraded: boolean;
  reason?: string;
};

function approxKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (v: number) => (v * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
}

/**
 * Deduplicates city results strictly by reliable geographic ID (`osm:*` IDs are never merged).
 * Curated fallback items are appended only when they don't duplicate an already-present city
 * by ID or by identical normalized name/region/country within 10 km.
 */
export function mergeCityResults(remote: CityOption[], localFallback: CityOption[], limit = 6): CityOption[] {
  const merged: CityOption[] = [];
  const seenIds = new Set<string>();

  for (const city of remote) {
    const id = city.id || buildCityId(city);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    merged.push({ ...city, id });
  }

  for (const city of localFallback) {
    if (merged.length >= limit) break;
    if (seenIds.has(city.id)) continue;
    const isSamePlace = merged.some(
      (existing) =>
        normalizeText(existing.name) === normalizeText(city.name) &&
        normalizeText(existing.country) === normalizeText(city.country) &&
        approxKm(existing.latitude, existing.longitude, city.latitude, city.longitude) <= 10,
    );
    if (isSamePlace) continue;
    seenIds.add(city.id);
    merged.push(city);
  }

  return merged.slice(0, limit);
}

/**
 * City autocomplete centralized through PubRush backend (`/api/bars/cities`) so Photon
 * traffic is cached, rate-limited, and daily-budgeted server-side.
 * Falls back cleanly to curated French cities when the proxy or Photon is unavailable.
 */
export async function searchCities(
  query: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
  apiBase = "/api",
): Promise<CitySearchResult> {
  const trimmed = query.trim();
  const localMatches = filterPopularCities(trimmed, 6);
  if (trimmed.length < 2) {
    return { cities: localMatches, degraded: false };
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const params = new URLSearchParams({ q: trimmed });
    const response = await fetchFn(`${apiBase}/bars/cities?${params.toString()}`, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        cities: localMatches,
        degraded: true,
        reason: response.status === 429 ? "rate_limited" : "unavailable",
      };
    }
    const raw = (await response.json()) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    const parsed: CityOption[] = [];
    for (const item of list) {
      if (!isValidCity(item)) continue;
      const obj = item as CityOption;
      parsed.push({
        id: typeof obj.id === "string" && obj.id.trim() ? obj.id : buildCityId(obj),
        name: obj.name.trim(),
        county: obj.county?.trim() || undefined,
        region: obj.region?.trim() || undefined,
        country: obj.country.trim(),
        latitude: obj.latitude,
        longitude: obj.longitude,
      });
    }
    return { cities: mergeCityResults(parsed, localMatches, 6), degraded: false };
  } catch {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return { cities: localMatches, degraded: true, reason: "network" };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
}
