import type { RouteBounds } from "./types";

export const OPENFREEMAP_DARK_STYLE_URL =
  "https://tiles.openfreemap.org/styles/dark";

export const OPENFREEMAP_ATTRIBUTION =
  'OpenFreeMap &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

export const MAPLIBRE_WORKER_PATH = "/maplibre-gl-worker.js";

const STYLE_FETCH_TIMEOUT_MS = 8_000;
const TILE_URL_COORDS_RE =
  /\/(\d+)\/(\d+)\/(\d+)\.(?:pbf|mvt|png|webp|jpe?g)(?:\?.*)?$/i;

export function getMapLibreWorkerUrl(version?: string): string {
  const cleanVersion = typeof version === "string" ? version.trim() : "";
  return cleanVersion
    ? `${MAPLIBRE_WORKER_PATH}?v=${encodeURIComponent(cleanVersion)}`
    : MAPLIBRE_WORKER_PATH;
}

export function getConfiguredMapStyleUrl(): string {
  const configured =
    typeof process !== "undefined"
      ? (process.env.NEXT_PUBLIC_MAP_STYLE_URL || "").trim()
      : "";
  return configured || OPENFREEMAP_DARK_STYLE_URL;
}

/**
 * Converts Web Mercator XYZ tile coordinates into WGS84 [minLng, maxLng, minLat, maxLat].
 */
export function tileCoordsToLngLatBounds(
  z: number,
  x: number,
  y: number
): { minLng: number; maxLng: number; minLat: number; maxLat: number } {
  const n = Math.pow(2, z);
  const tileLat = (ty: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI;
  const minLng = (x / n) * 360 - 180;
  const maxLng = ((x + 1) / n) * 360 - 180;
  const maxLat = tileLat(y);
  const minLat = tileLat(y + 1);
  return { minLng, maxLng, minLat, maxLat };
}

export function parseTileCoordsFromUrl(
  url: string
): { z: number; x: number; y: number } | null {
  if (typeof url !== "string" || !url) return null;
  let pathToParse = url;
  try {
    pathToParse = new URL(url).pathname;
  } catch {
    pathToParse = url.split(/[?#]/)[0] || url;
  }
  const match = pathToParse.match(TILE_URL_COORDS_RE);
  if (!match) return null;
  const z = Number.parseInt(match[1], 10);
  const x = Number.parseInt(match[2], 10);
  const y = Number.parseInt(match[3], 10);
  if (
    !Number.isInteger(z) ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    z < 0 ||
    z > 24 ||
    x < 0 ||
    y < 0
  ) {
    return null;
  }
  const limit = Math.pow(2, z);
  if (x >= limit || y >= limit) return null;
  return { z, x, y };
}

/**
 * Strictly restricts tile URL requests to tiles intersecting the public route bounds.
 * Non-tile style assets (style JSON, TileJSON, sprites, glyph fonts) remain allowed.
 */
export function isTileUrlAllowedForRouteBounds(
  url: string,
  routeBounds: RouteBounds
): boolean {
  const coords = parseTileCoordsFromUrl(url);
  if (!coords) return true;
  const tile = tileCoordsToLngLatBounds(coords.z, coords.x, coords.y);
  return (
    tile.maxLng >= routeBounds.minLng &&
    tile.minLng <= routeBounds.maxLng &&
    tile.maxLat >= routeBounds.minLat &&
    tile.minLat <= routeBounds.maxLat
  );
}

/**
 * Deep-clones a MapLibre style and clamps every vector/raster source's `bounds`
 * to `routeBounds`, inlining resolved TileJSON metadata so remote TileJSON
 * cannot override the route-perimeter clamp.
 */
export function clampStyleToRouteBounds(
  rawStyle: Record<string, unknown>,
  routeBounds: RouteBounds,
  resolvedTileJsonByUrl: Record<string, Record<string, unknown>> = {}
): Record<string, unknown> {
  const cloned = JSON.parse(JSON.stringify(rawStyle)) as Record<string, unknown>;
  const rawSources = cloned.sources;
  if (!rawSources || typeof rawSources !== "object" || Array.isArray(rawSources)) {
    return cloned;
  }

  const clampedBbox: [number, number, number, number] = [
    routeBounds.minLng,
    routeBounds.minLat,
    routeBounds.maxLng,
    routeBounds.maxLat,
  ];

  const sources = rawSources as Record<string, Record<string, unknown>>;
  for (const source of Object.values(sources)) {
    if (!source || typeof source !== "object") continue;
    if (source.type !== "vector" && source.type !== "raster") continue;

    const tileJsonUrl = typeof source.url === "string" ? source.url : null;
    if (tileJsonUrl && resolvedTileJsonByUrl[tileJsonUrl]) {
      const tileJson = resolvedTileJsonByUrl[tileJsonUrl];
      if (Array.isArray(tileJson.tiles)) {
        source.tiles = [...tileJson.tiles];
      }
      if (typeof tileJson.minzoom === "number") {
        source.minzoom = tileJson.minzoom;
      }
      if (typeof tileJson.maxzoom === "number") {
        source.maxzoom = tileJson.maxzoom;
      }
      source.attribution =
        typeof tileJson.attribution === "string" && tileJson.attribution.trim()
          ? tileJson.attribution
          : OPENFREEMAP_ATTRIBUTION;
      delete source.url;
    }

    source.bounds = [...clampedBbox];
  }

  return cloned;
}

async function fetchJsonNoReferrer(
  url: string,
  fetchFn: typeof fetch
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STYLE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, {
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid style JSON");
    }
    return data as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadPrivacyClampedMapStyle(
  styleUrl: string,
  routeBounds: RouteBounds,
  fetchFn: typeof fetch = fetch
): Promise<Record<string, unknown>> {
  const rawStyle = await fetchJsonNoReferrer(styleUrl, fetchFn);
  const resolvedTileJsonByUrl: Record<string, Record<string, unknown>> = {};

  const rawSources = rawStyle.sources;
  if (rawSources && typeof rawSources === "object" && !Array.isArray(rawSources)) {
    const entries = Object.values(rawSources as Record<string, Record<string, unknown>>);
    await Promise.all(
      entries.map(async (source) => {
        if (!source || typeof source !== "object") return;
        if (source.type !== "vector" && source.type !== "raster") return;
        if (typeof source.url !== "string" || !source.url) return;
        try {
          resolvedTileJsonByUrl[source.url] = await fetchJsonNoReferrer(
            source.url,
            fetchFn
          );
        } catch {
          // Leave source.url intact if TileJSON fetch fails; bounds still clamped
        }
      })
    );
  }

  return clampStyleToRouteBounds(rawStyle, routeBounds, resolvedTileJsonByUrl);
}
