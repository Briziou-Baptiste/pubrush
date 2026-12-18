export type CityOption = {
  name: string;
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
  { name: "Paris", region: "Île-de-France", country: "France", latitude: 48.8566, longitude: 2.3522 },
  { name: "Lyon", region: "Auvergne-Rhône-Alpes", country: "France", latitude: 45.764, longitude: 4.8357 },
  { name: "Marseille", region: "Provence-Alpes-Côte d’Azur", country: "France", latitude: 43.2965, longitude: 5.3698 },
  { name: "Toulouse", region: "Occitanie", country: "France", latitude: 43.6047, longitude: 1.4442 },
  { name: "Bordeaux", region: "Nouvelle-Aquitaine", country: "France", latitude: 44.8378, longitude: -0.5792 },
  { name: "Lille", region: "Hauts-de-France", country: "France", latitude: 50.6292, longitude: 3.0573 },
  { name: "Nantes", region: "Pays de la Loire", country: "France", latitude: 47.2184, longitude: -1.5536 },
  { name: "Strasbourg", region: "Grand Est", country: "France", latitude: 48.5734, longitude: 7.7521 },
  { name: "Montpellier", region: "Occitanie", country: "France", latitude: 43.6108, longitude: 3.8767 },
  { name: "Nice", region: "Provence-Alpes-Côte d’Azur", country: "France", latitude: 43.7102, longitude: 7.262 },
  { name: "Rennes", region: "Bretagne", country: "France", latitude: 48.1173, longitude: -1.6778 },
  { name: "Grenoble", region: "Auvergne-Rhône-Alpes", country: "France", latitude: 45.1885, longitude: 5.7245 },
  { name: "Angers", region: "Pays de la Loire", country: "France", latitude: 47.4784, longitude: -0.5632 },
  { name: "Dijon", region: "Bourgogne-Franche-Comté", country: "France", latitude: 47.322, longitude: 5.0415 },
  { name: "Reims", region: "Grand Est", country: "France", latitude: 49.2583, longitude: 4.0317 },
  { name: "Tours", region: "Centre-Val de Loire", country: "France", latitude: 47.3941, longitude: 0.6848 },
];

export const PREFERRED_CITY_STORAGE_KEY = "pubrush:preferred-city:v1";

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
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
    return isValidCity(parsed) ? parsed : null;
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
        name: city.name.trim(),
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

type PhotonFeature = {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: string;
    state?: string;
    country?: string;
    city?: string;
    osm_key?: string;
    osm_value?: string;
    type?: string;
  };
};

export type CitySearchResult = {
  cities: CityOption[];
  degraded: boolean;
};

/**
 * Free OpenStreetMap city autocomplete via Photon with curated local fallback.
 * Sends no referrer and never transmits personal GPS coordinates.
 */
export async function searchCities(
  query: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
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
    const params = new URLSearchParams({ q: trimmed, limit: "6", lang: "fr" });
    params.append("osm_tag", "place:city");
    params.append("osm_tag", "place:town");
    params.append("osm_tag", "place:village");
    const response = await fetchFn(`https://photon.komoot.io/api/?${params.toString()}`, {
      signal: controller.signal,
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { features?: PhotonFeature[] };
    const merged: CityOption[] = [];
    const seen = new Set<string>();

    const push = (city: CityOption) => {
      const key = `${normalizeText(city.name)}:${normalizeText(city.country)}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(city);
    };

    for (const feature of data.features ?? []) {
      const coords = feature.geometry?.coordinates;
      const props = feature.properties;
      if (!coords || coords.length < 2 || !props?.name) continue;
      const [lon, lat] = coords;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      push({
        name: props.name,
        region: props.state,
        country: props.country || "France",
        latitude: lat,
        longitude: lon,
      });
    }

    for (const city of localMatches) {
      if (merged.length >= 6) break;
      push(city);
    }

    return { cities: merged.slice(0, 6), degraded: false };
  } catch {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return { cities: localMatches, degraded: true };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
}
