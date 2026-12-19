"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Crosshair, MapPin, Plus } from "lucide-react";
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
  StyleSpecification,
} from "maplibre-gl";
import {
  getConfiguredMapStyleUrl,
  getMapLibreWorkerUrl,
} from "@/lib/barathon/mapStyle";
import {
  getVenueKey,
  isSameVenue,
  type LatLng,
  type RouteSegment,
} from "@/lib/barathon/routing";

export type PlanningMapStop = {
  id: string | number;
  name: string;
  street?: string;
  city?: string;
  latitude: number;
  longitude: number;
  stop_type?: string;
};

export type PlanningMapCandidate = {
  name: string;
  street?: string;
  city?: string;
  latitude: number;
  longitude: number;
  stop_type: string;
  estimated_minutes?: number | null;
};

export type PlanningMapProps = {
  stops: PlanningMapStop[];
  candidates?: PlanningMapCandidate[];
  segments?: RouteSegment[];
  focusCenter?: LatLng | null;
  localPosition?: LatLng | null;
  highlightedKey?: string | null;
  editable?: boolean;
  className?: string;
  heightClassName?: string;
  onAddCandidate?: (venue: PlanningMapCandidate) => void;
  onRemoveStop?: (stop: PlanningMapStop) => void;
  onHighlight?: (key: string | null) => void;
  onViewportChange?: (center: LatLng) => void;
};

const DEFAULT_FRANCE_CENTER: LatLng = { latitude: 46.603354, longitude: 1.888334 };
const WALKING_SOURCE_ID = "pubrush-planning-walking";
const WALKING_LAYER_ID = "pubrush-planning-walking-line";
const ESTIMATE_SOURCE_ID = "pubrush-planning-estimate";
const ESTIMATE_LAYER_ID = "pubrush-planning-estimate-line";

const isValidCoord = (lat: unknown, lng: unknown): boolean =>
  typeof lat === "number" &&
  typeof lng === "number" &&
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  Math.abs(lat) <= 90 &&
  Math.abs(lng) <= 180;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildLineCollection(
  segments: RouteSegment[],
  stops: PlanningMapStop[],
  kind: "walking" | "straight_line",
): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  if (segments.length > 0) {
    for (const seg of segments) {
      if (seg.status !== kind || seg.coordinates.length < 2) continue;
      features.push({
        type: "Feature",
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: seg.coordinates.map((c) => [c.longitude, c.latitude]),
        },
      });
    }
  } else if (kind === "straight_line" && stops.length >= 2) {
    features.push({
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: stops.map((s) => [s.longitude, s.latitude]),
      },
    });
  }
  return { type: "FeatureCollection", features };
}

function clearMarkers(markers: MapLibreMarker[]): void {
  for (const marker of markers) marker.remove();
  markers.length = 0;
}

type StopMarkerRefItem = { keys: string[]; el: HTMLButtonElement; badge: HTMLSpanElement };
type CandidateMarkerRefItem = { key: string; el: HTMLButtonElement; badge: HTMLSpanElement };

function updateMarkerHighlights(
  stopItems: StopMarkerRefItem[],
  candidateItems: CandidateMarkerRefItem[],
  highlightedKey: string | null,
): void {
  for (const item of stopItems) {
    const active = highlightedKey !== null && item.keys.includes(highlightedKey);
    item.el.style.setProperty("z-index", active ? "12" : "6");
    item.badge.style.setProperty("transform", active ? "scale(1.18)" : "scale(1)");
    item.badge.style.setProperty("border-color", active ? "#fef08a" : "#f8fafc");
  }
  for (const item of candidateItems) {
    const active = highlightedKey !== null && item.key === highlightedKey;
    item.el.style.setProperty("z-index", active ? "10" : "3");
    item.badge.style.setProperty("transform", active ? "scale(1.22)" : "scale(1)");
    item.badge.style.setProperty("background-color", active ? "#f43f5e" : "#0f172a");
    item.badge.style.setProperty("color", active ? "#ffffff" : "#fda4af");
    item.badge.style.setProperty("border-color", active ? "#ffffff" : "#fb7185");
  }
}

function enhanceDarkBasemapReadability(map: MapLibreMap): void {
  const style = map.getStyle();
  if (!style || !Array.isArray(style.layers)) return;

  for (const layer of style.layers) {
    if (!layer || !("id" in layer)) continue;
    const id = layer.id.toLowerCase();
    // Skip PubRush overlay layers
    if (id.startsWith("pubrush-")) continue;

    try {
      if (layer.type === "line" && (id.includes("road") || id.includes("street") || id.includes("path") || id.includes("pedestrian") || id.includes("bridge") || id.includes("highway") || id.includes("tunnel"))) {
        if (id.includes("casing") || id.includes("outline")) {
          map.setPaintProperty(layer.id, "line-color", "#1e293b");
          map.setPaintProperty(layer.id, "line-opacity", 0.9);
        } else if (id.includes("minor") || id.includes("service") || id.includes("street") || id.includes("path") || id.includes("pedestrian")) {
          map.setPaintProperty(layer.id, "line-color", "#475569");
          map.setPaintProperty(layer.id, "line-opacity", 0.9);
        } else if (id.includes("secondary") || id.includes("tertiary")) {
          map.setPaintProperty(layer.id, "line-color", "#64748b");
          map.setPaintProperty(layer.id, "line-opacity", 0.95);
        } else if (id.includes("primary") || id.includes("trunk") || id.includes("motorway")) {
          map.setPaintProperty(layer.id, "line-color", "#94a3b8");
          map.setPaintProperty(layer.id, "line-opacity", 0.95);
        }
      } else if (layer.type === "symbol" && (id.includes("road") || id.includes("street") || id.includes("label") || id.includes("place") || id.includes("name") || id.includes("highway"))) {
        map.setPaintProperty(layer.id, "text-color", id.includes("road") || id.includes("street") || id.includes("highway") ? "#e2e8f0" : "#f1f5f9");
        map.setPaintProperty(layer.id, "text-halo-color", "rgba(9, 13, 24, 0.92)");
        map.setPaintProperty(layer.id, "text-halo-width", 1.5);
        map.setPaintProperty(layer.id, "text-opacity", 0.95);
      }
    } catch {
      // Ignore individual layer style properties unsupported by MapLibre for that layer type.
    }
  }
}

export default function PlanningMap({
  stops,
  candidates = [],
  segments = [],
  focusCenter = null,
  localPosition = null,
  highlightedKey = null,
  editable = false,
  className = "",
  heightClassName = "h-[360px] sm:h-[420px] lg:h-[520px]",
  onAddCandidate,
  onRemoveStop,
  onHighlight,
  onViewportChange,
}: PlanningMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const stopMarkersRef = useRef<MapLibreMarker[]>([]);
  const candidateMarkersRef = useRef<MapLibreMarker[]>([]);
  const stopMarkerElsRef = useRef<Array<{ keys: string[]; el: HTMLButtonElement; badge: HTMLSpanElement }>>([]);
  const candidateMarkerElsRef = useRef<Array<{ key: string; el: HTMLButtonElement; badge: HTMLSpanElement }>>([]);
  const selfMarkersRef = useRef<MapLibreMarker[]>([]);
  const styleLoadedRef = useRef(false);
  const viewportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFocusRef = useRef<string | null>(null);
  const hasAutoFitStopsRef = useRef(false);

  const onAddRef = useRef(onAddCandidate);
  const onRemoveRef = useRef(onRemoveStop);
  const onHighlightRef = useRef(onHighlight);
  const onViewportRef = useRef(onViewportChange);
  const stopsRef = useRef<PlanningMapStop[]>([]);
  const segmentsRef = useRef<RouteSegment[]>([]);

  useEffect(() => {
    onAddRef.current = onAddCandidate;
    onRemoveRef.current = onRemoveStop;
    onHighlightRef.current = onHighlight;
    onViewportRef.current = onViewportChange;
  }, [onAddCandidate, onRemoveStop, onHighlight, onViewportChange]);

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);

  const validStops = useMemo(
    () => stops.filter((s) => isValidCoord(s.latitude, s.longitude)),
    [stops],
  );

  const validCandidates = useMemo(
    () =>
      candidates.filter(
        (c) =>
          isValidCoord(c.latitude, c.longitude) &&
          !validStops.some((s) => isSameVenue(s, c)),
      ),
    [candidates, validStops],
  );

  const hasWalkingRoute = useMemo(
    () => segments.some((seg) => seg.status === "walking"),
    [segments],
  );
  const hasEstimatedRoute = useMemo(
    () => segments.some((seg) => seg.status === "straight_line") || (segments.length === 0 && validStops.length >= 2),
    [segments, validStops.length],
  );
  const hasUnavailableRoute = useMemo(
    () => segments.some((seg) => seg.status === "unavailable"),
    [segments],
  );

  useEffect(() => {
    stopsRef.current = validStops;
    segmentsRef.current = segments;
  }, [validStops, segments]);

  useEffect(() => {
    if (typeof window === "undefined" || !containerRef.current) return;
    let cancelled = false;
    let mapInstance: MapLibreMap | null = null;

    async function init() {
      try {
        const styleUrl = getConfiguredMapStyleUrl();
        const styleController = new AbortController();
        const styleTimer = setTimeout(() => styleController.abort(), 8000);
        const [maplibreMod, styleRes] = await Promise.all([
          import("maplibre-gl"),
          fetch(styleUrl, { referrerPolicy: "no-referrer", signal: styleController.signal }),
        ]).finally(() => clearTimeout(styleTimer));
        await import("maplibre-gl/dist/maplibre-gl.css");

        if (!styleRes.ok) throw new Error(`Style HTTP ${styleRes.status}`);
        const styleJson = (await styleRes.json()) as StyleSpecification;

        const maplibre = (
          "default" in maplibreMod && maplibreMod.default
            ? maplibreMod.default
            : maplibreMod
        ) as typeof import("maplibre-gl");

        if (cancelled || !containerRef.current) return;

        maplibreRef.current = maplibre;
        if (typeof maplibre.setWorkerUrl === "function") {
          const workerVersion =
            typeof maplibre.getVersion === "function" ? maplibre.getVersion() : "";
          maplibre.setWorkerUrl(getMapLibreWorkerUrl(workerVersion));
        }

        const initialStops = stopsRef.current;
        const initialCenter =
          initialStops.length > 0
            ? { latitude: initialStops[0].latitude, longitude: initialStops[0].longitude }
            : focusCenter && isValidCoord(focusCenter.latitude, focusCenter.longitude)
              ? focusCenter
              : DEFAULT_FRANCE_CENTER;
        const initialZoom = initialStops.length > 0 ? 14 : focusCenter ? 13 : 5.5;

        mapInstance = new maplibre.Map({
          container: containerRef.current,
          style: styleJson,
          center: [initialCenter.longitude, initialCenter.latitude],
          zoom: initialZoom,
          minZoom: 4,
          maxZoom: 18,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
          attributionControl: false,
        });

        mapInstance.addControl(
          new maplibre.NavigationControl({ showCompass: false }),
          "top-left",
        );

        mapInstance.on("load", () => {
          if (cancelled || !mapInstance) return;
          enhanceDarkBasemapReadability(mapInstance);
          if (!mapInstance.getSource(WALKING_SOURCE_ID)) {
            mapInstance.addSource(WALKING_SOURCE_ID, {
              type: "geojson",
              data: buildLineCollection(segmentsRef.current, stopsRef.current, "walking"),
            });
            mapInstance.addLayer({
              id: WALKING_LAYER_ID,
              type: "line",
              source: WALKING_SOURCE_ID,
              layout: { "line-join": "round", "line-cap": "round" },
              paint: {
                "line-color": "#f43f5e",
                "line-width": 4,
                "line-opacity": 0.92,
              },
            });
          }
          if (!mapInstance.getSource(ESTIMATE_SOURCE_ID)) {
            mapInstance.addSource(ESTIMATE_SOURCE_ID, {
              type: "geojson",
              data: buildLineCollection(segmentsRef.current, stopsRef.current, "straight_line"),
            });
            mapInstance.addLayer({
              id: ESTIMATE_LAYER_ID,
              type: "line",
              source: ESTIMATE_SOURCE_ID,
              layout: { "line-join": "round", "line-cap": "round" },
              paint: {
                "line-color": "#f59e0b",
                "line-width": 3,
                "line-opacity": 0.85,
                "line-dasharray": [2, 2],
              },
            });
          }
          styleLoadedRef.current = true;
          mapInstance.resize();
        });

        mapInstance.on("moveend", () => {
          if (cancelled || !mapInstance || !onViewportRef.current) return;
          if (viewportTimerRef.current) clearTimeout(viewportTimerRef.current);
          viewportTimerRef.current = setTimeout(() => {
            if (!mapInstance) return;
            const c = mapInstance.getCenter();
            if (isValidCoord(c.lat, c.lng)) {
              onViewportRef.current?.({ latitude: c.lat, longitude: c.lng });
            }
          }, 250);
        });

        mapInstance.on("error", () => {
          if (cancelled) return;
          if (!styleLoadedRef.current) {
            setMapError("Carte indisponible pour le moment. La recherche et la liste restent actives.");
          }
        });

        mapRef.current = mapInstance;
        setMapError(null);
        setMapReady(true);

        setTimeout(() => mapInstance?.resize(), 120);
      } catch {
        if (!cancelled) {
          setMapError("Carte indisponible hors connexion. La recherche et la liste restent actives.");
        }
      }
    }

    void init();

    return () => {
      cancelled = true;
      styleLoadedRef.current = false;
      if (viewportTimerRef.current) clearTimeout(viewportTimerRef.current);
      clearMarkers(stopMarkersRef.current);
      clearMarkers(candidateMarkersRef.current);
      clearMarkers(selfMarkersRef.current);
      if (mapInstance) mapInstance.remove();
      mapRef.current = null;
      hasAutoFitStopsRef.current = false;
      setMapReady(false);
    };
    // Initialize map once per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Center map smoothly when explicit focusCenter changes (e.g. user selects a city)
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !focusCenter || !isValidCoord(focusCenter.latitude, focusCenter.longitude)) {
      return;
    }
    const focusKey = `${focusCenter.latitude.toFixed(4)}:${focusCenter.longitude.toFixed(4)}`;
    if (lastFocusRef.current === focusKey) return;
    lastFocusRef.current = focusKey;
    map.easeTo({
      center: [focusCenter.longitude, focusCenter.latitude],
      zoom: 13.5,
      duration: 500,
    });
  }, [mapReady, focusCenter]);

  // Update route polylines
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !styleLoadedRef.current) return;
    const walkingSrc = map.getSource(WALKING_SOURCE_ID) as GeoJSONSource | undefined;
    walkingSrc?.setData(buildLineCollection(segments, validStops, "walking"));
    const estSrc = map.getSource(ESTIMATE_SOURCE_ID) as GeoJSONSource | undefined;
    estSrc?.setData(buildLineCollection(segments, validStops, "straight_line"));
  }, [mapReady, segments, validStops]);

  // Update selected stop markers
  useEffect(() => {
    const maplibre = maplibreRef.current;
    const map = mapRef.current;
    if (!mapReady || !maplibre || !map) return;

    clearMarkers(stopMarkersRef.current);
    stopMarkerElsRef.current = [];

    validStops.forEach((stop, index) => {
      const key = getVenueKey(stop);
      const stopKey = `stop:${stop.id}`;

      const el = document.createElement("button");
      el.type = "button";
      el.className = "pubrush-planning-stop";
      el.setAttribute("aria-label", `Étape ${index + 1} : ${stop.name}`);
      el.style.zIndex = "6";
      el.style.cursor = "pointer";
      el.style.background = "transparent";
      el.style.border = "none";
      el.style.padding = "0";
      const badge = document.createElement("span");
      badge.textContent = String(index + 1);
      badge.style.cssText =
        "width:30px;height:30px;border-radius:9999px;background:linear-gradient(135deg,#e11d48,#7c3aed);color:#ffffff;border:2.5px solid #f8fafc;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12px;box-shadow:0 4px 16px rgba(0,0,0,0.55);transition:transform 120ms ease,border-color 120ms ease;";
      el.appendChild(badge);
      stopMarkerElsRef.current.push({ keys: [key, stopKey], el, badge });

      el.addEventListener("mouseenter", () => onHighlightRef.current?.(key));
      el.addEventListener("mouseleave", () => onHighlightRef.current?.(null));
      el.addEventListener("focus", () => onHighlightRef.current?.(key));
      el.addEventListener("blur", () => onHighlightRef.current?.(null));

      const popupContent = document.createElement("div");
      popupContent.style.cssText =
        "font-family:system-ui,-apple-system,sans-serif;min-width:170px;color:#0f172a;";
      const meta = [stop.street, stop.city].filter(Boolean).join(", ");
      const directionsUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
        `${stop.latitude},${stop.longitude}`,
      )}&travelmode=walking`;
      popupContent.innerHTML = `
        <div style="font-size:11px;font-weight:700;color:#be123c;margin-bottom:2px;">Étape ${index + 1}</div>
        <div style="font-size:13px;font-weight:800;margin-bottom:${meta ? "2px" : "8px"};">${escapeHtml(stop.name)}</div>
        ${meta ? `<div style="font-size:11px;color:#475569;margin-bottom:8px;">${escapeHtml(meta)}</div>` : ""}
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
          <a href="${escapeHtml(directionsUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;padding:5px 9px;border-radius:8px;background:#f1f5f9;color:#0f172a;font-size:11px;font-weight:700;text-decoration:none;border:1px solid #cbd5e1;">Itinéraire ↗</a>
        </div>
      `;

      const popup = new maplibre.Popup({
        offset: 18,
        focusAfterOpen: false,
        closeButton: true,
        closeOnClick: true,
      }).setDOMContent(popupContent);

      if (editable && onRemoveRef.current) {
        const actions = popupContent.lastElementChild;
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.textContent = "Retirer";
        removeBtn.style.cssText =
          "padding:5px 9px;border-radius:8px;background:#e11d48;color:#ffffff;font-size:11px;font-weight:700;border:none;cursor:pointer;";
        removeBtn.addEventListener("click", () => {
          popup.remove();
          onRemoveRef.current?.(stop);
        });
        actions?.appendChild(removeBtn);
      }

      const marker = new maplibre.Marker({ element: el, anchor: "center" })
        .setLngLat([stop.longitude, stop.latitude])
        .setPopup(popup)
        .addTo(map);
      stopMarkersRef.current.push(marker);
    });

    if (!hasAutoFitStopsRef.current && validStops.length > 0 && !focusCenter) {
      hasAutoFitStopsRef.current = true;
      if (validStops.length === 1) {
        map.jumpTo({
          center: [validStops[0].longitude, validStops[0].latitude],
          zoom: 15,
        });
      } else {
        const bounds = validStops.reduce(
          (acc, s) => acc.extend([s.longitude, s.latitude]),
          new maplibre.LngLatBounds(
            [validStops[0].longitude, validStops[0].latitude],
            [validStops[0].longitude, validStops[0].latitude],
          ),
        );
        map.fitBounds(bounds, { padding: 56, maxZoom: 16, duration: 0 });
      }
    } else if (validStops.length >= 2 && focusCenter) {
      const bounds = validStops.reduce(
        (acc, s) => acc.extend([s.longitude, s.latitude]),
        new maplibre.LngLatBounds(
          [validStops[0].longitude, validStops[0].latitude],
          [validStops[0].longitude, validStops[0].latitude],
        ),
      );
      if (!hasAutoFitStopsRef.current) {
        hasAutoFitStopsRef.current = true;
        map.fitBounds(bounds, { padding: 56, maxZoom: 15.5, duration: 300 });
      }
    }
  }, [mapReady, validStops, editable, focusCenter]);

  // Update candidate bar markers (distinct from numbered stops, never recreated on highlight)
  useEffect(() => {
    const maplibre = maplibreRef.current;
    const map = mapRef.current;
    if (!mapReady || !maplibre || !map) return;

    clearMarkers(candidateMarkersRef.current);
    candidateMarkerElsRef.current = [];

    validCandidates.forEach((venue) => {
      const key = getVenueKey(venue);

      const el = document.createElement("button");
      el.type = "button";
      el.className = "pubrush-planning-candidate";
      el.setAttribute("aria-label", `Bar trouvé : ${venue.name}`);
      el.style.zIndex = "3";
      el.style.cursor = "pointer";
      el.style.background = "transparent";
      el.style.border = "none";
      el.style.padding = "0";
      const badge = document.createElement("span");
      badge.textContent = "+";
      badge.style.cssText =
        "width:22px;height:22px;border-radius:9999px;background:#0f172a;color:#fda4af;border:2px solid #fb7185;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;box-shadow:0 3px 10px rgba(0,0,0,0.45);transition:transform 120ms ease,background-color 120ms ease,border-color 120ms ease;";
      el.appendChild(badge);
      candidateMarkerElsRef.current.push({ key, el, badge });

      el.addEventListener("mouseenter", () => onHighlightRef.current?.(key));
      el.addEventListener("mouseleave", () => onHighlightRef.current?.(null));
      el.addEventListener("focus", () => onHighlightRef.current?.(key));
      el.addEventListener("blur", () => onHighlightRef.current?.(null));

      const popupContent = document.createElement("div");
      popupContent.style.cssText =
        "font-family:system-ui,-apple-system,sans-serif;min-width:170px;color:#0f172a;";
      const meta = [venue.street, venue.city].filter(Boolean).join(", ");
      const walkInfo =
        venue.estimated_minutes != null
          ? `<div style="font-size:11px;color:#0f766e;font-weight:600;margin-bottom:6px;">≈ ${venue.estimated_minutes} min à pied</div>`
          : "";
      popupContent.innerHTML = `
        <div style="font-size:11px;font-weight:700;color:#64748b;margin-bottom:2px;">Bar trouvé</div>
        <div style="font-size:13px;font-weight:800;margin-bottom:${meta || walkInfo ? "2px" : "8px"};">${escapeHtml(venue.name)}</div>
        ${meta ? `<div style="font-size:11px;color:#475569;margin-bottom:6px;">${escapeHtml(meta)}</div>` : ""}
        ${walkInfo}
      `;

      const popup = new maplibre.Popup({
        offset: 16,
        focusAfterOpen: false,
        closeButton: true,
        closeOnClick: true,
      }).setDOMContent(popupContent);

      if (onAddRef.current) {
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.textContent = "Ajouter au parcours";
        addBtn.style.cssText =
          "width:100%;padding:6px 10px;border-radius:8px;background:linear-gradient(90deg,#e11d48,#7c3aed);color:#ffffff;font-size:12px;font-weight:700;border:none;cursor:pointer;";
        addBtn.addEventListener("click", () => {
          popup.remove();
          onAddRef.current?.(venue);
        });
        popupContent.appendChild(addBtn);
      }

      const marker = new maplibre.Marker({ element: el, anchor: "center" })
        .setLngLat([venue.longitude, venue.latitude])
        .setPopup(popup)
        .addTo(map);
      candidateMarkersRef.current.push(marker);
    });
  }, [mapReady, validCandidates]);

  // Mutate marker styles in place on highlight to preserve open popups and keyboard focus.
  useEffect(() => {
    updateMarkerHighlights(stopMarkerElsRef.current, candidateMarkerElsRef.current, highlightedKey);
  }, [highlightedKey, validStops, validCandidates]);

  // Render optional opt-in local GPS position (RAM only)
  useEffect(() => {
    const maplibre = maplibreRef.current;
    const map = mapRef.current;
    if (!mapReady || !maplibre || !map) return;

    clearMarkers(selfMarkersRef.current);
    if (!localPosition || !isValidCoord(localPosition.latitude, localPosition.longitude)) {
      return;
    }

    const el = document.createElement("div");
    el.className = "pubrush-self-pin";
    el.style.zIndex = "8";
    el.innerHTML = `<div style="width:16px;height:16px;border-radius:9999px;background:#10b981;border:2.5px solid #ffffff;box-shadow:0 0 0 4px rgba(16,185,129,0.3),0 2px 8px rgba(0,0,0,0.4);"></div>`;
    const popup = new maplibre.Popup({
      offset: 12,
      focusAfterOpen: false,
      closeButton: true,
      closeOnClick: true,
    }).setHTML(
      `<div style="font-family:system-ui,-apple-system,sans-serif;color:#0f172a;font-size:12px;font-weight:700;">Ta position (session locale uniquement)</div>`,
    );

    const marker = new maplibre.Marker({ element: el, anchor: "center" })
      .setLngLat([localPosition.longitude, localPosition.latitude])
      .setPopup(popup)
      .addTo(map);
    selfMarkersRef.current.push(marker);
    // A successful explicit geolocation recentres once; a pan never changes localPosition.
    hasAutoFitStopsRef.current = true;
    map.jumpTo({ center: [localPosition.longitude, localPosition.latitude], zoom: 16 });
  }, [mapReady, localPosition]);

  function handleFitStops() {
    const maplibre = maplibreRef.current;
    const map = mapRef.current;
    if (!maplibre || !map) return;
    if (validStops.length === 1) {
      map.easeTo({
        center: [validStops[0].longitude, validStops[0].latitude],
        zoom: 15,
      });
      return;
    }
    if (validStops.length >= 2) {
      const bounds = validStops.reduce(
        (acc, s) => acc.extend([s.longitude, s.latitude]),
        new maplibre.LngLatBounds(
          [validStops[0].longitude, validStops[0].latitude],
          [validStops[0].longitude, validStops[0].latitude],
        ),
      );
      map.fitBounds(bounds, { padding: 48, maxZoom: 16 });
      return;
    }
    if (validCandidates.length > 0) {
      const bounds = validCandidates.reduce(
        (acc, c) => acc.extend([c.longitude, c.latitude]),
        new maplibre.LngLatBounds(
          [validCandidates[0].longitude, validCandidates[0].latitude],
          [validCandidates[0].longitude, validCandidates[0].latitude],
        ),
      );
      map.fitBounds(bounds, { padding: 48, maxZoom: 15 });
    }
  }

  return (
    <div
      role="region"
      aria-label="Carte interactive du parcours"
      className={`overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-900/90 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <MapPin className="size-4 shrink-0 text-rose-400" aria-hidden />
          <span className="font-bold text-white">Carte interactive</span>
          <span className="truncate text-slate-400">
            · {validStops.length} étape{validStops.length > 1 ? "s" : ""}
            {validCandidates.length > 0
              ? ` · ${validCandidates.length} résultat${validCandidates.length > 1 ? "s" : ""}`
              : ""}
          </span>
        </div>
        {(validStops.length > 0 || validCandidates.length > 0) && (
          <button
            type="button"
            onClick={handleFitStops}
            className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/80 px-2.5 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
          >
            <Crosshair className="size-3.5 text-rose-400" aria-hidden />
            <span>Recentrer</span>
          </button>
        )}
      </div>

      {mapError && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
        >
          <AlertTriangle className="size-4 shrink-0 text-amber-400" aria-hidden />
          <span>{mapError}</span>
        </div>
      )}

      <div className={`relative w-full bg-slate-950 ${heightClassName}`}>
        {!mapReady && !mapError && (
          <div className="absolute inset-0 z-10 flex items-center justify-center text-xs text-slate-400">
            Chargement de la carte…
          </div>
        )}
        <div
          ref={containerRef}
          tabIndex={0}
          className="size-full"
          aria-label="Zone de carte interactive"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 bg-slate-950/80 px-3.5 py-2 text-[11px] text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block size-2.5 rounded-full bg-linear-to-br from-rose-500 to-violet-600" />
            Étape sélectionnée
          </span>
          {onAddCandidate && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex size-3 items-center justify-center rounded-full border border-rose-400 bg-slate-900 text-rose-300">
                <Plus className="size-2" aria-hidden />
              </span>
              Bar trouvé
            </span>
          )}
          {hasWalkingRoute && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3.5 bg-rose-500" />
              Itinéraire piéton
            </span>
          )}
          {hasEstimatedRoute && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3.5 border-t-2 border-dashed border-amber-400" />
              Estimation (vol d’oiseau)
            </span>
          )}
          {hasUnavailableRoute && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3.5 border-t-2 border-dotted border-slate-500" />
              Segment indisponible
            </span>
          )}
          {localPosition && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-full bg-emerald-400" />
              Ma position
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
          <span>OpenFreeMap ©</span>
          <a
            href="https://openmaptiles.org/"
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-slate-700 underline-offset-2 hover:text-slate-300"
          >
            OpenMapTiles
          </a>
          <span>·</span>
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-slate-700 underline-offset-2 hover:text-slate-300"
          >
            OpenStreetMap
          </a>
          {hasWalkingRoute && (
            <>
              <span>·</span>
              <a
                href="https://openrouteservice.org/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-slate-400 underline decoration-slate-600 underline-offset-2 hover:text-slate-200"
              >
                © openrouteservice by HeiGIT
              </a>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
