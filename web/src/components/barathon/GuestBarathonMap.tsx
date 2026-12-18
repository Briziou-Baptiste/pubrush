"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Crosshair, Info, List, MapPin, Navigation } from "lucide-react";
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
  StyleSpecification,
} from "maplibre-gl";
import {
  BarathonStop,
  FriendLocation,
  LocalGpsPosition,
  computeRouteTileBounds,
  formatRelativeFreshness,
  getExternalDirectionsUrl,
  isCoordinateWithinRouteBounds,
  isValidCoordinate,
  sortStops,
} from "@/lib/barathon/types";
import {
  getConfiguredMapStyleUrl,
  getMapLibreWorkerUrl,
  isTileUrlAllowedForRouteBounds,
  loadPrivacyClampedMapStyle,
} from "@/lib/barathon/mapStyle";

export interface GuestBarathonMapProps {
  stops: BarathonStop[];
  currentStopId: number | null;
  planning?: boolean;
  friendsLocations: Record<number, FriendLocation>;
  localPosition: LocalGpsPosition | null;
  onFallbackToList?: () => void;
  nowMs?: number;
  monoNowMs?: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function initialsOf(username: string): string {
  const clean = username.trim();
  if (!clean) return "??";
  return clean.slice(0, 2).toUpperCase();
}

const ROUTE_SOURCE_ID = "pubrush-route-source";
const ROUTE_LAYER_ID = "pubrush-route-line";

function buildRouteGeoJson(stops: BarathonStop[]): GeoJSON.FeatureCollection {
  if (stops.length < 2) {
    return { type: "FeatureCollection", features: [] };
  }
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: stops.map((s) => [s.longitude, s.latitude]),
        },
      },
    ],
  };
}

function clearMarkers(markers: MapLibreMarker[]): void {
  for (const marker of markers) {
    marker.remove();
  }
  markers.length = 0;
}

/**
 * Privacy-hardened MapLibre GL map (OpenFreeMap Dark) for web barathon participants.
 *
 * Strict GPS privacy guarantee:
 * - Map initial center, fitBounds, recenter actions, maxBounds, style source `bounds`,
 *   and `transformRequest` tile firewall are computed EXCLUSIVELY from the barathon's
 *   public route stops (`computeRouteTileBounds`).
 * - Personal GPS (`localPosition`) and friend GPS (`friendsLocations`) are rendered
 *   purely client-side as DOM markers (`Popup({ focusAfterOpen: false })`) and NEVER
 *   determine tile requests sent to OpenFreeMap.
 */
export default function GuestBarathonMap({
  stops,
  currentStopId,
  planning = false,
  friendsLocations,
  localPosition,
  onFallbackToList,
  nowMs = Date.now(),
  monoNowMs,
}: GuestBarathonMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const stopMarkersRef = useRef<MapLibreMarker[]>([]);
  const friendMarkersRef = useRef<MapLibreMarker[]>([]);
  const selfMarkersRef = useRef<MapLibreMarker[]>([]);
  const styleLoadedRef = useRef(false);
  const hasFittedInitialBoundsRef = useRef(false);

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);

  const validStops = useMemo(
    () =>
      sortStops(stops).filter((s) => isValidCoordinate(s.latitude, s.longitude)),
    [stops]
  );

  const routeBounds = useMemo(
    () => computeRouteTileBounds(validStops),
    [validStops]
  );

  const routeBoundsRef = useRef(routeBounds);
  routeBoundsRef.current = routeBounds;

  const validStopsRef = useRef(validStops);
  validStopsRef.current = validStops;

  const currentStop = useMemo(
    () => validStops.find((s) => s.id === currentStopId) ?? validStops[0] ?? null,
    [validStops, currentStopId]
  );

  const friendsList = useMemo(
    () =>
      Object.values(friendsLocations).filter((f) =>
        isValidCoordinate(f.latitude, f.longitude)
      ),
    [friendsLocations]
  );

  const localOutsideRoute = useMemo(() => {
    if (!localPosition || !routeBounds) return false;
    return !isCoordinateWithinRouteBounds(
      localPosition.latitude,
      localPosition.longitude,
      routeBounds
    );
  }, [localPosition, routeBounds]);

  const friendsOutsideCount = useMemo(() => {
    if (!routeBounds) return 0;
    return friendsList.filter(
      (f) => !isCoordinateWithinRouteBounds(f.latitude, f.longitude, routeBounds)
    ).length;
  }, [friendsList, routeBounds]);

  // Initialize MapLibre GL client-side only, strictly locked to route stops bounds
  useEffect(() => {
    const initialBounds = routeBoundsRef.current;
    if (typeof window === "undefined" || !containerRef.current || !initialBounds) {
      return;
    }

    let cancelled = false;
    let mapInstance: MapLibreMap | null = null;

    async function initMap() {
      try {
        const [maplibreMod, clampedStyle] = await Promise.all([
          import("maplibre-gl"),
          loadPrivacyClampedMapStyle(getConfiguredMapStyleUrl(), initialBounds!),
        ]);
        await import("maplibre-gl/dist/maplibre-gl.css");

        const maplibre = (
          "default" in maplibreMod && maplibreMod.default
            ? maplibreMod.default
            : maplibreMod
        ) as typeof import("maplibre-gl");

        if (cancelled || !containerRef.current || !routeBoundsRef.current) return;

        maplibreRef.current = maplibre;
        if (typeof maplibre.setWorkerUrl === "function") {
          const workerVersion =
            typeof maplibre.getVersion === "function" ? maplibre.getVersion() : "";
          maplibre.setWorkerUrl(getMapLibreWorkerUrl(workerVersion));
        }
        const activeBounds = routeBoundsRef.current;

        mapInstance = new maplibre.Map({
          container: containerRef.current,
          style: clampedStyle as unknown as StyleSpecification,
          center: [activeBounds.centerLng, activeBounds.centerLat],
          zoom: 15,
          minZoom: 12,
          maxZoom: 18,
          maxBounds: [
            [activeBounds.minLng, activeBounds.minLat],
            [activeBounds.maxLng, activeBounds.maxLat],
          ],
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
          attributionControl: false,
          transformRequest: (url, resourceType) => {
            const boundsNow = routeBoundsRef.current;
            if (
              boundsNow &&
              resourceType === "Tile" &&
              !isTileUrlAllowedForRouteBounds(url, boundsNow)
            ) {
              throw new Error("Blocked tile outside route bounds");
            }
            return { url };
          },
        });

        mapInstance.addControl(
          new maplibre.NavigationControl({ showCompass: false }),
          "top-left"
        );
        mapInstance.addControl(
          new maplibre.AttributionControl({
            compact: true,
          }),
          "bottom-right"
        );

        mapInstance.on("load", () => {
          if (cancelled || !mapInstance) return;
          if (!mapInstance.getSource(ROUTE_SOURCE_ID)) {
            mapInstance.addSource(ROUTE_SOURCE_ID, {
              type: "geojson",
              data: buildRouteGeoJson(validStopsRef.current),
            });
          }
          if (!mapInstance.getLayer(ROUTE_LAYER_ID)) {
            mapInstance.addLayer({
              id: ROUTE_LAYER_ID,
              type: "line",
              source: ROUTE_SOURCE_ID,
              layout: {
                "line-join": "round",
                "line-cap": "round",
              },
              paint: {
                "line-color": "#f59e0b",
                "line-width": 3.5,
                "line-opacity": 0.85,
                "line-dasharray": [2, 2],
              },
            });
          }
          styleLoadedRef.current = true;
          mapInstance.resize();
        });

        mapInstance.on("error", (ev: { error?: { message?: string } }) => {
          if (cancelled) return;
          const msg = ev?.error?.message || "";
          if (msg.includes("Blocked tile outside route bounds")) {
            return;
          }
          if (!styleLoadedRef.current) {
            setMapError(
              "Les tuiles cartographiques sont indisponibles pour le moment. Utilise la vue liste."
            );
          }
        });

        mapRef.current = mapInstance;
        setMapError(null);
        setMapReady(true);

        setTimeout(() => {
          mapInstance?.resize();
        }, 120);
      } catch {
        if (!cancelled) {
          setMapError(
            "Les tuiles cartographiques sont indisponibles hors connexion. Utilise la vue liste."
          );
        }
      }
    }

    void initMap();

    return () => {
      cancelled = true;
      styleLoadedRef.current = false;
      clearMarkers(stopMarkersRef.current);
      clearMarkers(friendMarkersRef.current);
      clearMarkers(selfMarkersRef.current);
      if (mapInstance) {
        mapInstance.remove();
      }
      mapRef.current = null;
      hasFittedInitialBoundsRef.current = false;
      setMapReady(false);
    };
    // Initialize map once when route bounds become available
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeBounds !== null]);

  // Render route polyline, numbered stop markers, and keep maxBounds aligned to stops ONLY
  useEffect(() => {
    const maplibre = maplibreRef.current;
    const map = mapRef.current;
    if (!mapReady || !maplibre || !map || !routeBounds) return;

    map.setMaxBounds([
      [routeBounds.minLng, routeBounds.minLat],
      [routeBounds.maxLng, routeBounds.maxLat],
    ]);

    if (styleLoadedRef.current) {
      const routeSource = map.getSource(ROUTE_SOURCE_ID) as GeoJSONSource | undefined;
      if (routeSource && typeof routeSource.setData === "function") {
        routeSource.setData(buildRouteGeoJson(validStops));
      }
    }

    clearMarkers(stopMarkersRef.current);

    validStops.forEach((stop, idx) => {
      const isCurrent = stop.id === currentStopId;
      const isDone = stop.is_completed;

      const bg = isDone
        ? "#10b981"
        : isCurrent
        ? "#f59e0b"
        : "#1e293b";
      const fg = isDone || isCurrent ? "#020617" : "#f8fafc";
      const border = isCurrent ? "#fef3c7" : isDone ? "#6ee7b7" : "#64748b";
      const size = isCurrent ? 34 : 28;
      const label = isDone ? "✓" : String(idx + 1);

      const el = document.createElement("div");
      el.className = "pubrush-stop-pin";
      el.style.zIndex = isCurrent ? "5" : "2";
      el.style.cursor = "pointer";
      el.innerHTML = `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:${bg};color:${fg};border:2.5px solid ${border};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:${
        isCurrent ? 14 : 12
      }px;box-shadow:0 4px 14px rgba(0,0,0,0.45);">${label}</div>`;

      const statusLabel = isDone
        ? "Étape validée"
        : isCurrent
        ? "Étape actuelle"
        : `Étape ${idx + 1}`;

      const directionsUrl = getExternalDirectionsUrl(stop);
      const popupHtml = `
        <div style="font-family:system-ui,-apple-system,sans-serif;min-width:155px;color:#0f172a;">
          <div style="font-size:11px;font-weight:700;color:#b45309;margin-bottom:2px;">${escapeHtml(
            statusLabel
          )}</div>
          <div style="font-size:13px;font-weight:800;margin-bottom:6px;">${escapeHtml(
            stop.name
          )}</div>
          <a href="${escapeHtml(
            directionsUrl
          )}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:5px 10px;border-radius:8px;background:#f59e0b;color:#020617;font-size:12px;font-weight:700;text-decoration:none;">
            Itinéraire piéton ↗
          </a>
        </div>
      `;

      const popup = new maplibre.Popup({
        offset: 18,
        focusAfterOpen: false,
        closeButton: true,
        closeOnClick: true,
      }).setHTML(popupHtml);

      const marker = new maplibre.Marker({ element: el, anchor: "center" })
        .setLngLat([stop.longitude, stop.latitude])
        .setPopup(popup)
        .addTo(map);
      stopMarkersRef.current.push(marker);
    });

    if (!hasFittedInitialBoundsRef.current && validStops.length > 0) {
      hasFittedInitialBoundsRef.current = true;
      if (validStops.length === 1) {
        map.jumpTo({
          center: [validStops[0].longitude, validStops[0].latitude],
          zoom: 16,
        });
      } else {
        const bounds = validStops.reduce(
          (acc, s) => acc.extend([s.longitude, s.latitude]),
          new maplibre.LngLatBounds(
            [validStops[0].longitude, validStops[0].latitude],
            [validStops[0].longitude, validStops[0].latitude]
          )
        );
        map.fitBounds(bounds, { padding: 36, maxZoom: 16, duration: 0 });
      }
    }
  }, [mapReady, validStops, currentStopId, routeBounds]);

  // Reconcile GPS friend markers before painting, including on foreground invalidation.
  useLayoutEffect(() => {
    const maplibre = maplibreRef.current;
    const map = mapRef.current;
    if (!mapReady || !maplibre || !map) return;

    clearMarkers(friendMarkersRef.current);

    for (const friend of friendsList) {
      const badgeColor = friend.is_guest ? "#38bdf8" : "#f97316";
      const el = document.createElement("div");
      el.className = "pubrush-friend-pin";
      el.style.zIndex = "7";
      el.style.cursor = "pointer";
      el.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;">
        <div style="width:28px;height:28px;border-radius:9999px;background:${badgeColor};color:#020617;border:2px solid #ffffff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:10px;box-shadow:0 3px 10px rgba(0,0,0,0.45);">${escapeHtml(
          initialsOf(friend.username)
        )}</div>
        <div style="margin-top:2px;padding:1px 5px;border-radius:6px;background:rgba(2,6,23,0.88);color:#f8fafc;font-size:10px;font-weight:700;white-space:nowrap;border:1px solid rgba(255,255,255,0.15);">${escapeHtml(
          friend.username
        )}</div>
      </div>`;

      const freshness =
        friend.recordedAtMonoMs !== undefined && monoNowMs !== undefined
          ? formatRelativeFreshness(friend.recordedAtMonoMs, monoNowMs)
          : formatRelativeFreshness(friend.receivedAt, nowMs);
      const roleTag = friend.is_guest ? "Invité web" : "Participant mobile";
      const popupHtml = `
        <div style="font-family:system-ui,-apple-system,sans-serif;color:#0f172a;">
          <div style="font-size:13px;font-weight:800;">${escapeHtml(
            friend.username
          )}</div>
          <div style="font-size:11px;color:#475569;">${escapeHtml(
            roleTag
          )} · ${escapeHtml(freshness)}</div>
        </div>
      `;

      const popup = new maplibre.Popup({
        offset: 18,
        focusAfterOpen: false,
        closeButton: true,
        closeOnClick: true,
      }).setHTML(popupHtml);

      const marker = new maplibre.Marker({ element: el, anchor: "center" })
        .setLngLat([friend.longitude, friend.latitude])
        .setPopup(popup)
        .addTo(map);
      friendMarkersRef.current.push(marker);
    }
  }, [mapReady, friendsList, nowMs, monoNowMs]);

  // Render local opt-in user GPS marker purely client-side (RAM only; never moves viewport)
  useLayoutEffect(() => {
    const maplibre = maplibreRef.current;
    const map = mapRef.current;
    if (!mapReady || !maplibre || !map) return;

    clearMarkers(selfMarkersRef.current);

    if (
      !localPosition ||
      !isValidCoordinate(localPosition.latitude, localPosition.longitude)
    ) {
      return;
    }

    const el = document.createElement("div");
    el.className = "pubrush-self-pin";
    el.style.zIndex = "9";
    el.style.cursor = "pointer";
    el.innerHTML = `<div style="width:18px;height:18px;border-radius:9999px;background:#10b981;border:3px solid #ffffff;box-shadow:0 0 0 4px rgba(16,185,129,0.35),0 2px 8px rgba(0,0,0,0.4);"></div>`;

    const popup = new maplibre.Popup({
      offset: 14,
      focusAfterOpen: false,
      closeButton: true,
      closeOnClick: true,
    }).setHTML(
      `<div style="font-family:system-ui,-apple-system,sans-serif;color:#0f172a;font-size:12px;font-weight:700;">Ta position (affichage local uniquement)</div>`
    );

    const marker = new maplibre.Marker({ element: el, anchor: "center" })
      .setLngLat([localPosition.longitude, localPosition.latitude])
      .setPopup(popup)
      .addTo(map);
    selfMarkersRef.current.push(marker);
  }, [mapReady, localPosition]);

  // Recenter strictly on route stops ONLY (never uses personal or friend GPS)
  const handleRecenterRoute = () => {
    const maplibre = maplibreRef.current;
    const map = mapRef.current;
    if (!maplibre || !map || validStops.length === 0) return;

    if (validStops.length === 1) {
      map.easeTo({
        center: [validStops[0].longitude, validStops[0].latitude],
        zoom: 16,
      });
      return;
    }
    const bounds = validStops.reduce(
      (acc, s) => acc.extend([s.longitude, s.latitude]),
      new maplibre.LngLatBounds(
        [validStops[0].longitude, validStops[0].latitude],
        [validStops[0].longitude, validStops[0].latitude]
      )
    );
    map.fitBounds(bounds, { padding: 36, maxZoom: 16 });
  };

  // Focus on current barathon stop ONLY (public stop coordinates, never personal GPS)
  const handleCenterOnCurrentStop = () => {
    const map = mapRef.current;
    if (!map || !currentStop) return;
    map.easeTo({
      center: [currentStop.longitude, currentStop.latitude],
      zoom: 16,
    });
  };

  if (validStops.length === 0) {
    return (
      <div className="rounded-3xl bg-slate-900/70 border border-slate-800/80 p-6 text-center">
        <MapPin className="w-7 h-7 text-slate-500 mx-auto mb-2" aria-hidden="true" />
        <p className="text-sm text-slate-300 font-semibold mb-1">
          Coordonnées du parcours indisponibles
        </p>
        <p className="text-xs text-slate-400">
          La liste des étapes reste accessible ci-dessous.
        </p>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="Carte interactive du barathon"
      className="rounded-3xl bg-slate-900/80 border border-slate-800/80 overflow-hidden shadow-xl"
    >
      {/* Map toolbar */}
      <div className="px-4 py-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <MapPin className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
          <span className="text-xs font-bold text-white">
            Carte du parcours
          </span>
          <span className="text-[11px] text-slate-400">
            · {validStops.length} étape{validStops.length > 1 ? "s" : ""}
            {friendsList.length > 0
              ? ` · ${friendsList.length} ami${friendsList.length > 1 ? "s" : ""}`
              : ""}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleRecenterRoute}
            aria-label="Recentrer sur tout le parcours"
            className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
          >
            <Crosshair className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
            <span>Parcours</span>
          </button>

          {!planning && currentStop && (
            <button
              type="button"
              onClick={handleCenterOnCurrentStop}
              aria-label="Centrer sur l'étape actuelle"
              className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <Navigation className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Étape</span>
            </button>
          )}
        </div>
      </div>

      {/* Out-of-bounds GPS privacy indicator (client-side only, never alters tile bounds) */}
      {(localOutsideRoute || friendsOutsideCount > 0) && (
        <div
          role="status"
          className="px-4 py-2 bg-sky-500/10 border-b border-sky-500/20 flex items-center gap-2 text-[11px] text-sky-200"
        >
          <Info className="w-3.5 h-3.5 text-sky-400 shrink-0" aria-hidden="true" />
          <span>
            {localOutsideRoute && friendsOutsideCount > 0
              ? "Ta position et des participants sont hors du périmètre du parcours (voir « Amis localisés » ci-dessous)."
              : localOutsideRoute
              ? "Ta position est active mais située hors du périmètre du parcours (carte verrouillée sur les étapes pour protéger ta vie privée)."
              : `${friendsOutsideCount} participant${friendsOutsideCount > 1 ? "s sont" : " est"} situé${friendsOutsideCount > 1 ? "s" : ""} hors du périmètre du parcours (voir « Amis localisés » ci-dessous).`}
          </span>
        </div>
      )}

      {/* Map error / fallback notice */}
      {mapError && (
        <div className="px-4 py-3 bg-amber-500/10 border-b border-amber-500/20 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
            <span>{mapError}</span>
          </div>
          {onFallbackToList && (
            <button
              type="button"
              onClick={onFallbackToList}
              className="min-h-[44px] px-3 rounded-xl bg-amber-500 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <List className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Passer à la liste</span>
            </button>
          )}
        </div>
      )}

      {/* MapLibre container */}
      <div className="relative h-[340px] sm:h-[400px] w-full bg-slate-950">
        {!mapReady && !mapError && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-400 z-10">
            Chargement de la carte interactive…
          </div>
        )}
        <div
          ref={containerRef}
          tabIndex={0}
          className="h-full w-full z-0"
          aria-label="Zone de carte interactive limitée au périmètre du parcours"
        />
      </div>

      {/* Compact legend */}
      {!planning && <div className="px-4 py-2.5 bg-slate-950/80 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-400 inline-block" />
            Actuel
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 inline-block" />
            Validé / Moi
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-orange-500 inline-block" />
            Mobile
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-sky-400 inline-block" />
            Invité web
          </span>
        </div>
      </div>}
    </div>
  );
}
