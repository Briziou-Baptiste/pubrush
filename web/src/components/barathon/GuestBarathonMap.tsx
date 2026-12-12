"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Crosshair, List, MapPin, Navigation } from "lucide-react";
import {
  BarathonStop,
  FriendLocation,
  LocalGpsPosition,
  computeRouteTileBounds,
  formatRelativeFreshness,
  getExternalDirectionsUrl,
  isValidCoordinate,
  sortStops,
} from "@/lib/barathon/types";

export interface GuestBarathonMapProps {
  stops: BarathonStop[];
  currentStopId: number | null;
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

const DARK_TILES_URL =
  "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png";
const DARK_TILES_ATTR =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>';

const OSM_FALLBACK_URL = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_FALLBACK_ATTR =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/**
 * Privacy-hardened Leaflet map for web barathon participants.
 *
 * Strict GPS privacy guarantee:
 * - Map initial center, fitBounds, recenter actions, and maxBounds are computed
 *   EXCLUSIVELY from the barathon's public route stops (`computeRouteTileBounds`).
 * - Personal GPS (`localPosition`) and friend GPS (`friendsLocations`) are rendered
 *   purely client-side as DOM markers and NEVER determine tile requests sent to
 *   CARTO or OpenStreetMap.
 */
export default function GuestBarathonMap({
  stops,
  currentStopId,
  friendsLocations,
  localPosition,
  onFallbackToList,
  nowMs = Date.now(),
  monoNowMs,
}: GuestBarathonMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const leafletRef = useRef<typeof import("leaflet") | null>(null);
  const mapRef = useRef<import("leaflet").Map | null>(null);
  const tileLayerRef = useRef<import("leaflet").TileLayer | null>(null);
  const routeLayerRef = useRef<import("leaflet").LayerGroup | null>(null);
  const friendsLayerRef = useRef<import("leaflet").LayerGroup | null>(null);
  const selfLayerRef = useRef<import("leaflet").LayerGroup | null>(null);
  const hasFittedInitialBoundsRef = useRef(false);

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [tileFallbackUsed, setTileFallbackUsed] = useState(false);

  const validStops = useMemo(
    () =>
      sortStops(stops).filter((s) => isValidCoordinate(s.latitude, s.longitude)),
    [stops]
  );

  const routeBounds = useMemo(
    () => computeRouteTileBounds(validStops),
    [validStops]
  );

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

  // Initialize Leaflet client-side only, strictly locked to route stops bounds
  useEffect(() => {
    if (typeof window === "undefined" || !containerRef.current || !routeBounds) {
      return;
    }

    let cancelled = false;
    let mapInstance: import("leaflet").Map | null = null;

    async function initMap() {
      try {
        const L = await import("leaflet");
        await import("leaflet/dist/leaflet.css");
        if (cancelled || !containerRef.current || !routeBounds) return;

        leafletRef.current = L;

        const maxLatLngBounds = L.latLngBounds(
          [routeBounds.minLat, routeBounds.minLng],
          [routeBounds.maxLat, routeBounds.maxLng]
        );

        mapInstance = L.map(containerRef.current, {
          center: [routeBounds.centerLat, routeBounds.centerLng],
          zoom: 15,
          minZoom: 12,
          maxZoom: 18,
          maxBounds: maxLatLngBounds,
          maxBoundsViscosity: 1.0,
          zoomControl: true,
          attributionControl: true,
        });

        let tileErrorCount = 0;
        let switchedToOsm = false;

        const primaryTiles = L.tileLayer(DARK_TILES_URL, {
          attribution: DARK_TILES_ATTR,
          subdomains: "abcd",
          maxZoom: 18,
          bounds: maxLatLngBounds,
        });

        primaryTiles.on("tileerror", () => {
          tileErrorCount += 1;
          if (!switchedToOsm && tileErrorCount >= 4 && mapInstance) {
            switchedToOsm = true;
            setTileFallbackUsed(true);
            primaryTiles.remove();
            const fallbackTiles = L.tileLayer(OSM_FALLBACK_URL, {
              attribution: OSM_FALLBACK_ATTR,
              subdomains: "abc",
              maxZoom: 18,
              bounds: maxLatLngBounds,
            });
            fallbackTiles.on("tileerror", () => {
              setMapError(
                "Les tuiles cartographiques sont indisponibles hors connexion. Utilise la vue liste."
              );
            });
            fallbackTiles.addTo(mapInstance);
            tileLayerRef.current = fallbackTiles;
          }
        });

        primaryTiles.addTo(mapInstance);
        tileLayerRef.current = primaryTiles;

        routeLayerRef.current = L.layerGroup().addTo(mapInstance);
        friendsLayerRef.current = L.layerGroup().addTo(mapInstance);
        selfLayerRef.current = L.layerGroup().addTo(mapInstance);

        mapRef.current = mapInstance;
        setMapError(null);
        setMapReady(true);

        setTimeout(() => {
          mapInstance?.invalidateSize();
        }, 120);
      } catch {
        if (!cancelled) {
          setMapError(
            "Impossible de charger la carte interactive sur cet appareil."
          );
        }
      }
    }

    void initMap();

    return () => {
      cancelled = true;
      if (mapInstance) {
        mapInstance.remove();
      }
      mapRef.current = null;
      tileLayerRef.current = null;
      routeLayerRef.current = null;
      friendsLayerRef.current = null;
      selfLayerRef.current = null;
      hasFittedInitialBoundsRef.current = false;
      setMapReady(false);
    };
    // Initialize map once when route bounds become available
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeBounds !== null]);

  // Render route polyline, numbered stop markers, and keep maxBounds aligned to stops ONLY
  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    const layer = routeLayerRef.current;
    if (!mapReady || !L || !map || !layer || !routeBounds) return;

    const maxLatLngBounds = L.latLngBounds(
      [routeBounds.minLat, routeBounds.minLng],
      [routeBounds.maxLat, routeBounds.maxLng]
    );
    map.setMaxBounds(maxLatLngBounds);
    if (tileLayerRef.current?.options) {
      tileLayerRef.current.options.bounds = maxLatLngBounds;
    }

    layer.clearLayers();

    if (validStops.length >= 2) {
      const latLngs: [number, number][] = validStops.map((s) => [
        s.latitude,
        s.longitude,
      ]);
      L.polyline(latLngs, {
        color: "#f59e0b",
        weight: 3.5,
        opacity: 0.8,
        dashArray: "7 6",
      }).addTo(layer);
    }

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

      const icon = L.divIcon({
        className: "pubrush-stop-pin",
        html: `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:${bg};color:${fg};border:2.5px solid ${border};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:${
          isCurrent ? 14 : 12
        }px;box-shadow:0 4px 14px rgba(0,0,0,0.45);">${label}</div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
        popupAnchor: [0, -size / 2],
      });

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

      L.marker([stop.latitude, stop.longitude], {
        icon,
        zIndexOffset: isCurrent ? 500 : 100,
      })
        .bindPopup(popupHtml)
        .addTo(layer);
    });

    if (!hasFittedInitialBoundsRef.current && validStops.length > 0) {
      hasFittedInitialBoundsRef.current = true;
      const bounds = L.latLngBounds(
        validStops.map((s) => [s.latitude, s.longitude] as [number, number])
      );
      if (validStops.length === 1) {
        map.setView([validStops[0].latitude, validStops[0].longitude], 16);
      } else {
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
      }
    }
  }, [mapReady, validStops, currentStopId, routeBounds]);

  // Reconcile GPS layers before painting, including on foreground invalidation.
  useLayoutEffect(() => {
    const L = leafletRef.current;
    const layer = friendsLayerRef.current;
    if (!mapReady || !L || !layer) return;

    layer.clearLayers();

    for (const friend of friendsList) {
      const badgeColor = friend.is_guest ? "#38bdf8" : "#f97316";
      const icon = L.divIcon({
        className: "pubrush-friend-pin",
        html: `<div style="display:flex;flex-direction:column;align-items:center;">
          <div style="width:28px;height:28px;border-radius:9999px;background:${badgeColor};color:#020617;border:2px solid #ffffff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:10px;box-shadow:0 3px 10px rgba(0,0,0,0.45);">${escapeHtml(
            initialsOf(friend.username)
          )}</div>
          <div style="margin-top:2px;padding:1px 5px;border-radius:6px;background:rgba(2,6,23,0.88);color:#f8fafc;font-size:10px;font-weight:700;white-space:nowrap;border:1px solid rgba(255,255,255,0.15);">${escapeHtml(
            friend.username
          )}</div>
        </div>`,
        iconSize: [64, 46],
        iconAnchor: [32, 14],
        popupAnchor: [0, -14],
      });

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

      L.marker([friend.latitude, friend.longitude], {
        icon,
        zIndexOffset: 700,
        autoPanOnFocus: false,
      })
        .bindPopup(popupHtml, { autoPan: false, keepInView: false })
        .addTo(layer);
    }
  }, [mapReady, friendsList, nowMs, monoNowMs]);

  // Render local opt-in user GPS marker purely client-side (RAM only; never moves viewport)
  useLayoutEffect(() => {
    const L = leafletRef.current;
    const layer = selfLayerRef.current;
    if (!mapReady || !L || !layer) return;

    layer.clearLayers();

    if (
      !localPosition ||
      !isValidCoordinate(localPosition.latitude, localPosition.longitude)
    ) {
      return;
    }

    if (localPosition.accuracy && localPosition.accuracy <= 250) {
      L.circle([localPosition.latitude, localPosition.longitude], {
        radius: localPosition.accuracy,
        color: "#10b981",
        fillColor: "#10b981",
        fillOpacity: 0.14,
        weight: 1,
        interactive: false,
      }).addTo(layer);
    }

    const selfIcon = L.divIcon({
      className: "pubrush-self-pin",
      html: `<div style="width:18px;height:18px;border-radius:9999px;background:#10b981;border:3px solid #ffffff;box-shadow:0 0 0 4px rgba(16,185,129,0.35),0 2px 8px rgba(0,0,0,0.4);"></div>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });

    L.marker([localPosition.latitude, localPosition.longitude], {
      icon: selfIcon,
      zIndexOffset: 900,
      autoPanOnFocus: false,
    })
      .bindPopup(
        `<div style="font-family:system-ui,-apple-system,sans-serif;color:#0f172a;font-size:12px;font-weight:700;">Ta position (affichage local uniquement)</div>`,
        { autoPan: false, keepInView: false }
      )
      .addTo(layer);
  }, [mapReady, localPosition]);

  // Recenter strictly on route stops ONLY (never uses personal or friend GPS)
  const handleRecenterRoute = () => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map || validStops.length === 0) return;

    if (validStops.length === 1) {
      map.setView([validStops[0].latitude, validStops[0].longitude], 16);
      return;
    }
    const stopPoints: [number, number][] = validStops.map((s) => [
      s.latitude,
      s.longitude,
    ]);
    map.fitBounds(L.latLngBounds(stopPoints), { padding: [36, 36], maxZoom: 16 });
  };

  // Focus on current barathon stop ONLY (public stop coordinates, never personal GPS)
  const handleCenterOnCurrentStop = () => {
    const map = mapRef.current;
    if (!map || !currentStop) return;
    map.setView([currentStop.latitude, currentStop.longitude], 16);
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

          {currentStop && (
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

      {/* Map error / tile fallback notice */}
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

      {/* Leaflet container */}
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
      <div className="px-4 py-2.5 bg-slate-950/80 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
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
        {tileFallbackUsed && (
          <span className="text-[10px] text-slate-500">Tuiles OSM de secours</span>
        )}
      </div>
    </div>
  );
}
