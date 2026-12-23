"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  AlertTriangle,
  Check,
  Compass,
  LocateFixed,
  MapPin,
  Navigation,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Rushy, RushyBanner } from "@/components/Rushy";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_RADIUS_MINUTES,
  filterPopularCities,
  formatCityContext,
  RADIUS_OPTIONS,
  readPreferredCity,
  searchCities,
  writePreferredCity,
  type CityOption,
} from "@/lib/barathon/citySearch";
import { request } from "@/lib/barathon/member";
import {
  formatDistance,
  getHaversineDistanceKm,
  getVenueKey,
  isSameVenue,
  type LatLng,
} from "@/lib/barathon/routing";
import { WEB_API, WebApiError } from "@/lib/webSession";

export type Venue = {
  name: string;
  street?: string;
  city?: string;
  latitude: number;
  longitude: number;
  stop_type: string;
  estimated_minutes?: number | null;
};

type SearchAnchor = "city" | "viewport" | "last_stop" | "geolocation";
type GeoState = "idle" | "consent" | "locating" | "granted" | "denied" | "unavailable";

const EMPTY_VENUES: Venue[] = [];

export default function VenueSearch({
  onSelect,
  onSessionLost,
  disabled = false,
  action = "Ajouter",
  disableDuplicates = true,
  selectedStops = [],
  onRemoveVenue,
  viewportCenter = null,
  city = undefined,
  onCityChange,
  onResultsChange,
  onLocalPositionChange,
  highlightedKey = null,
  onHighlight,
}: {
  onSelect: (venue: Venue) => void;
  onSessionLost: () => void;
  disabled?: boolean;
  action?: string;
  disableDuplicates?: boolean;
  selectedStops?: Array<{ name: string; latitude: number; longitude: number }>;
  onRemoveVenue?: (venue: Venue) => void;
  viewportCenter?: LatLng | null;
  city?: CityOption | null;
  onCityChange?: (city: CityOption | null) => void;
  onResultsChange?: (venues: Venue[]) => void;
  onLocalPositionChange?: (pos: LatLng | null) => void;
  highlightedKey?: string | null;
  onHighlight?: (key: string | null) => void;
}) {
  const cityInputId = useId();
  const cityListId = useId();
  const venueListId = useId();
  const [suggestIndex, setSuggestIndex] = useState(-1);
  const [suggesting, setSuggesting] = useState(false);
  const lastAutoRequest = useRef(0);
  const autoQuery = useRef("");

  // Internal city state if parent doesn't control it
  const [internalCity, setInternalCity] = useState<CityOption | null>(null);
  const activeCity = city !== undefined ? city : internalCity;

  const [draftCityQuery, setDraftCityQuery] = useState<string | null>(null);
  const cityQuery = draftCityQuery ?? activeCity?.name ?? "";
  const [cityOptions, setCityOptions] = useState<CityOption[]>(() => filterPopularCities("", 6));
  const [cityOpen, setCityOpen] = useState(false);
  const [cityHighlightIdx, setCityHighlightIdx] = useState(-1);
  const [cityDegraded, setCityDegraded] = useState(false);
  const [cityLoading, setCityLoading] = useState(false);

  // Bar search state
  const [query, setQuery] = useState("");
  const [anchor, setAnchor] = useState<SearchAnchor>("city");
  const [radiusMinutes, setRadiusMinutes] = useState<number>(DEFAULT_RADIUS_MINUTES);
  const [results, setResults] = useState<Venue[]>([]);
  const [resultsContextKey, setResultsContextKey] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  const [searchMode, setSearchMode] = useState<"text" | "nearby" | null>(null);
  const [providerNotice, setProviderNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingContextKey, setLoadingContextKey] = useState<string | null>(null);

  // Explicit opt-in geolocation (RAM only, never persisted)
  const [geoState, setGeoState] = useState<GeoState>("idle");
  const [geoPosition, setGeoPosition] = useState<LatLng | null>(null);
  const [geoError, setGeoError] = useState("");

  const searchControllerRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);
  const cityControllerRef = useRef<AbortController | null>(null);
  const citySeqRef = useRef(0);
  const cityDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hydratedCityRef = useRef(false);

  const onCityChangeRef = useRef(onCityChange);
  const onResultsChangeRef = useRef(onResultsChange);
  const onLocalPositionRef = useRef(onLocalPositionChange);

  useEffect(() => {
    onCityChangeRef.current = onCityChange;
    onResultsChangeRef.current = onResultsChange;
    onLocalPositionRef.current = onLocalPositionChange;
  }, [onCityChange, onResultsChange, onLocalPositionChange]);

  function invalidateSearch() {
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    searchSeqRef.current += 1;
    setResults([]);
    setResultsContextKey(null);
    setSearched(false);
    setSearchMode(null);
    setProviderNotice("");
    setError("");
    setLoading(false);
    setLoadingContextKey(null);
  }

  function applyCity(next: CityOption | null) {
    invalidateSearch();
    setInternalCity(next);
    setDraftCityQuery(null);
    writePreferredCity(next);
    onCityChangeRef.current?.(next);
  }

  function changeAnchor(next: SearchAnchor) {
    if (next !== anchor) invalidateSearch();
    setAnchor(next);
  }

  function changeRadius(nextMinutes: number) {
    if (nextMinutes !== radiusMinutes) invalidateSearch();
    setRadiusMinutes(nextMinutes);
  }

  // Hydrate remembered city preference once on client mount for BOTH controlled (null) and uncontrolled (undefined) usage.
  useEffect(() => {
    if (hydratedCityRef.current) return;
    hydratedCityRef.current = true;
    const saved = readPreferredCity();
    if (!saved) return;
    queueMicrotask(() => {
      setInternalCity(saved);
      if (city == null) onCityChangeRef.current?.(saved);
    });
  }, [city]);

  // Cleanup controllers on unmount
  useEffect(() => {
    return () => {
      searchControllerRef.current?.abort();
      searchControllerRef.current = null;
      cityControllerRef.current?.abort();
      cityControllerRef.current = null;
      if (cityDebounceRef.current) clearTimeout(cityDebounceRef.current);
    };
  }, []);

  const lastStop = selectedStops.length > 0 ? selectedStops[selectedStops.length - 1] : null;

  const anchorCoords = useMemo<LatLng | null>(() => {
    if (anchor === "geolocation" && geoPosition) return geoPosition;
    if (anchor === "last_stop" && lastStop) {
      return { latitude: lastStop.latitude, longitude: lastStop.longitude };
    }
    if (anchor === "viewport" && viewportCenter) return viewportCenter;
    if (activeCity) {
      return { latitude: activeCity.latitude, longitude: activeCity.longitude };
    }
    return null;
  }, [anchor, geoPosition, lastStop, viewportCenter, activeCity]);

  const coordSource = useMemo<"city" | "viewport" | "stop" | "gps" | null>(() => {
    if (anchor === "geolocation" && geoPosition) return "gps";
    if (anchor === "last_stop" && lastStop) return "stop";
    if (anchor === "viewport" && viewportCenter) return "viewport";
    if (activeCity) return "city";
    return null;
  }, [anchor, geoPosition, lastStop, viewportCenter, activeCity]);

  // Effective search identity centralizing cancellation & stale-response protection across all inputs.
  const searchContextKey = useMemo(() => {
    const coordDecimals = coordSource === "gps" || coordSource === "viewport" ? 3 : 4;
    const coordKey = anchorCoords
      ? `${anchorCoords.latitude.toFixed(coordDecimals)},${anchorCoords.longitude.toFixed(coordDecimals)}`
      : "none";
    return [
      activeCity?.id ?? "no-city",
      anchor,
      coordSource ?? "none",
      coordKey,
      radiusMinutes,
      query.trim().toLowerCase(),
    ].join("|");
  }, [activeCity?.id, anchor, coordSource, anchorCoords, radiusMinutes, query]);

  const currentContextKeyRef = useRef(searchContextKey);
  const previousContextKeyRef = useRef(searchContextKey);

  // Derived synchronously: results from any other context (e.g. delayed Lyon or pre-pan viewport)
  // can NEVER be rendered, even for a single frame, with zero microtask race conditions.
  const visibleResults = resultsContextKey === searchContextKey ? results : EMPTY_VENUES;
  const visibleSearched = resultsContextKey === searchContextKey && searched;
  const visibleProviderNotice = resultsContextKey === searchContextKey ? providerNotice : "";
  const visibleError = resultsContextKey === searchContextKey ? error : "";
  const visibleLoading = loading && loadingContextKey === searchContextKey;

  // Cancel any in-flight HTTP request when effective search context changes.
  useEffect(() => {
    currentContextKeyRef.current = searchContextKey;
    if (previousContextKeyRef.current !== searchContextKey) {
      previousContextKeyRef.current = searchContextKey;
      searchControllerRef.current?.abort();
      searchControllerRef.current = null;
      searchSeqRef.current += 1;
      setLoading(false);
      setLoadingContextKey(null);
      setResults([]);
      setResultsContextKey(null);
      setSearched(false);
      setSearchMode(null);
      setProviderNotice("");
      setError("");
    }
  }, [searchContextKey]);

  // Propagate ONLY context-matched results & local GPS to parent/map
  useEffect(() => {
    onResultsChangeRef.current?.(visibleResults);
  }, [visibleResults]);

  useEffect(() => {
    onLocalPositionRef.current?.(geoPosition);
  }, [geoPosition]);

  const radiusOption = RADIUS_OPTIONS.find((r) => r.maxTravelTimeMinutes === radiusMinutes) ?? RADIUS_OPTIONS[1];

  function handleCityInputChange(value: string) {
    setDraftCityQuery(value);
    setCityOpen(true);
    setCityHighlightIdx(-1);
    setCityOptions(filterPopularCities(value, 6));

    if (cityDebounceRef.current) clearTimeout(cityDebounceRef.current);
    cityControllerRef.current?.abort();

    if (value.trim().length < 2) {
      setCityDegraded(false);
      setCityLoading(false);
      return;
    }

    const seq = ++citySeqRef.current;
    cityDebounceRef.current = setTimeout(() => {
      const controller = new AbortController();
      cityControllerRef.current = controller;
      setCityLoading(true);
      void searchCities(value, controller.signal)
        .then((res) => {
          if (citySeqRef.current !== seq) return;
          setCityOptions(res.cities);
          setCityDegraded(res.degraded);
        })
        .catch(() => {
          // Aborted or cancelled — ignore stale
        })
        .finally(() => {
          if (citySeqRef.current === seq) setCityLoading(false);
        });
    }, 280);
  }

  function selectCity(option: CityOption) {
    if (cityDebounceRef.current) clearTimeout(cityDebounceRef.current);
    cityControllerRef.current?.abort();
    applyCity(option);
    setCityOpen(false);
    setCityHighlightIdx(-1);
    setAnchor("city");
    setError("");
    setProviderNotice("");
  }

  function handleCityKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!cityOpen) {
      if (event.key === "ArrowDown") {
        setCityOpen(true);
        setCityHighlightIdx(0);
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setCityHighlightIdx((prev) => Math.min(cityOptions.length - 1, prev + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCityHighlightIdx((prev) => Math.max(0, prev - 1));
    } else if (event.key === "Enter" && cityHighlightIdx >= 0 && cityOptions[cityHighlightIdx]) {
      event.preventDefault();
      selectCity(cityOptions[cityHighlightIdx]);
    } else if (event.key === "Escape") {
      setCityOpen(false);
      setCityHighlightIdx(-1);
    }
  }

  function requestGeolocation() {
    setGeoError("");
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeoState("unavailable");
      setGeoError("Géolocalisation indisponible sur cet appareil.");
      return;
    }
    setGeoState("locating");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords: LatLng = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
        };
        // Synchronously cancel any delayed non-GPS search before switching context.
        invalidateSearch();
        setGeoPosition(coords);
        setGeoState("granted");
        setAnchor("geolocation");
      },
      (err) => {
        setGeoPosition(null);
        setGeoState(err.code === err.PERMISSION_DENIED ? "denied" : "unavailable");
        setGeoError(
          err.code === err.PERMISSION_DENIED
            ? "Position refusée. Tu peux continuer avec le sélecteur de ville ou la zone visible."
            : "Impossible d’obtenir ta position pour le moment.",
        );
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60_000 },
    );
  }

  async function findByText(event?: FormEvent, automatic = false) {
    event?.preventDefault();
    const trimmed = query.trim();
    if (trimmed.length < (automatic ? 3 : 2)) return;
    if (automatic) lastAutoRequest.current = Date.now();
    else { autoQuery.current = ""; setSuggesting(false); }

    searchControllerRef.current?.abort();
    const controller = new AbortController();
    searchControllerRef.current = controller;
    const seq = ++searchSeqRef.current;
    const requestContextKey = searchContextKey;

    setError("");
    setProviderNotice("");
    setSearched(false);
    setSearchMode("text");
    setResults([]);
    setLoadingContextKey(requestContextKey);
    setLoading(true);

    try {
      const params = new URLSearchParams({ q: trimmed });
      if (automatic) params.set("autocomplete", "true");
      if (anchorCoords && coordSource) {
        // Minimize transmitted coordinate precision (~110 m) for personal GPS privacy.
        const decimals = coordSource === "gps" || coordSource === "viewport" ? 3 : 4;
        params.set("lat", anchorCoords.latitude.toFixed(decimals));
        params.set("lon", anchorCoords.longitude.toFixed(decimals));
        params.set("coord_source", coordSource);
      }
      const venues = await request<Venue[]>(`/bars/search?${params.toString()}`, controller);
      if (
        searchSeqRef.current !== seq ||
        currentContextKeyRef.current !== requestContextKey ||
        controller.signal.aborted
      ) {
        return;
      }
      setResults(Array.isArray(venues) ? (automatic ? venues.slice(0, 3) : venues) : []);
      setResultsContextKey(requestContextKey);
      setSearched(true);
    } catch (err) {
      if (
        searchSeqRef.current !== seq ||
        currentContextKeyRef.current !== requestContextKey
      ) {
        return;
      }
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        setResultsContextKey(requestContextKey);
        setError("Délai dépassé pour la recherche. Réessaie.");
        return;
      }
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else if (err instanceof WebApiError && err.status === 429) {
        if (automatic) lastAutoRequest.current = Date.now() + 58_000;
        setResultsContextKey(requestContextKey);
        setError("Limite de recherche atteinte. Patiente quelques secondes.");
      } else {
        setResultsContextKey(requestContextKey);
        setError("Recherche indisponible. Réessaie.");
      }
    } finally {
      if (searchSeqRef.current === seq && currentContextKeyRef.current === requestContextKey) {
        setLoading(false);
        setLoadingContextKey(null);
      }
    }
  }

  const findByTextRef = useRef(findByText);
  useEffect(() => { findByTextRef.current = findByText; });
  useEffect(() => {
    if (!suggesting || disabled || query.trim().length < 3 || autoQuery.current !== query) return;
    const delay = Math.max(400, lastAutoRequest.current + 2000 - Date.now());
    const timer = setTimeout(() => {
      if (autoQuery.current !== query) return;
      autoQuery.current = "";
      void findByTextRef.current(undefined, true);
    }, delay);
    return () => clearTimeout(timer);
  }, [query, suggesting, disabled, searchContextKey]);

  function selectSuggestion(venue: Venue) {
    if (disabled || (disableDuplicates && selectedStops.some(stop => isSameVenue(stop, venue)))) return;
    onSelect(venue);
    autoQuery.current = "";
    setSuggesting(false);
    setSuggestIndex(-1);
    setQuery("");
    invalidateSearch();
  }

  async function findNearby() {
    if (!anchorCoords) {
      setError("Choisis d’abord une ville ou active la géolocalisation.");
      return;
    }

    searchControllerRef.current?.abort();
    const controller = new AbortController();
    searchControllerRef.current = controller;
    const seq = ++searchSeqRef.current;
    const requestContextKey = searchContextKey;

    setError("");
    setProviderNotice("");
    setSearched(false);
    setSearchMode("nearby");
    setResults([]);
    setLoadingContextKey(requestContextKey);
    setLoading(true);

    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const decimals = coordSource === "gps" || coordSource === "viewport" ? 3 : 4;
      const params = new URLSearchParams({
        lat: anchorCoords.latitude.toFixed(decimals),
        lon: anchorCoords.longitude.toFixed(decimals),
        max_travel_time_minutes: String(radiusMinutes),
        filter_key: "bar",
        coord_source: coordSource ?? "unknown",
      });
      const res = await fetch(`${WEB_API}/bars/nearby?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (
        searchSeqRef.current !== seq ||
        currentContextKeyRef.current !== requestContextKey ||
        controller.signal.aborted
      ) {
        return;
      }
      if (res.status === 401) {
        onSessionLost();
        return;
      }
      if (!res.ok) {
        setResultsContextKey(requestContextKey);
        setProviderNotice(
          res.status === 404
            ? "Recherche à proximité indisponible sur cet environnement (utilise la recherche par nom)."
            : res.status === 429
              ? "Quota de recherche à proximité temporairement atteint. Réessaie plus tard."
              : "Fournisseur de bars à proximité indisponible (utilise la recherche par nom).",
        );
        setSearched(true);
        return;
      }

      const provider = (res.headers.get("X-Places-Provider") || "").toLowerCase();
      const reason = (res.headers.get("X-Places-Reason") || "").toLowerCase();
      const limited = res.headers.get("X-Places-Limited") === "true" || provider === "photon";
      const data = (await res.json()) as Venue[];
      if (
        searchSeqRef.current !== seq ||
        currentContextKeyRef.current !== requestContextKey ||
        controller.signal.aborted
      ) {
        return;
      }

      const list = Array.isArray(data) ? data : [];
      setResults(list);
      setResultsContextKey(requestContextKey);
      setSearched(true);
      if (reason === "daily_budget_exhausted" || reason === "provider_rate_limited" || reason === "provider_busy") {
        setProviderNotice("Quota temporaire des fournisseurs cartographiques atteint. Essaie la recherche par nom.");
      } else if (provider === "none") {
        setProviderNotice("Services cartographiques temporairement indisponibles.");
      } else if (limited && list.length > 0) {
        setProviderNotice("Résultats partiels (mode secours Photon). Essaie aussi la recherche par nom.");
      }
    } catch (err) {
      if (
        searchSeqRef.current !== seq ||
        currentContextKeyRef.current !== requestContextKey
      ) {
        return;
      }
      setResultsContextKey(requestContextKey);
      if (err instanceof DOMException && err.name === "AbortError") {
        setProviderNotice("Délai dépassé pour la recherche à proximité. Essaie un rayon plus court ou la recherche par nom.");
        return;
      }
      setProviderNotice("Fournisseur à proximité inaccessible. La recherche par nom reste disponible.");
    } finally {
      clearTimeout(timer);
      if (searchSeqRef.current === seq && currentContextKeyRef.current === requestContextKey) {
        setLoading(false);
        setLoadingContextKey(null);
      }
    }
  }

  return (
    <section className="pr-card flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Rushy state="searching" size={38} decorative />
          <h2 className="text-base font-bold text-white">Rechercher des bars</h2>
        </div>
        {activeCity && (
          <Badge variant="muted" className="gap-1 text-[11px]">
            <MapPin className="size-3 text-rose-400" aria-hidden />
            {activeCity.name}
          </Badge>
        )}
      </div>

      {/* City selector with autocomplete & preference memory */}
      <div className="relative flex flex-col gap-1">
        <label htmlFor={cityInputId} className="text-xs font-semibold text-slate-300">
          Ville de recherche
        </label>
        <div className="relative flex items-center">
          <input
            id={cityInputId}
            role="combobox"
            aria-expanded={cityOpen}
            aria-controls={cityListId}
            aria-autocomplete="list"
            placeholder="Choisir une ville (ex. Paris, Lyon…)"
            className="pr-field pr-9"
            value={cityQuery}
            onChange={(e) => handleCityInputChange(e.target.value)}
            onFocus={() => setCityOpen(true)}
            onBlur={() => setTimeout(() => setCityOpen(false), 150)}
            onKeyDown={handleCityKeyDown}
          />
          {cityQuery && (
            <button
              type="button"
              aria-label="Effacer la ville"
              onClick={() => {
                applyCity(null);
                setCityOptions(filterPopularCities("", 6));
                setCityOpen(true);
              }}
              className="absolute right-2 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          )}
        </div>
        {cityOpen && cityOptions.length > 0 && (
          <ul
            id={cityListId}
            role="listbox"
            className="absolute left-0 right-0 top-[calc(100%+4px)] z-30 max-h-56 overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 p-1 shadow-xl"
          >
            {cityOptions.map((option, idx) => {
              const isSelected = Boolean(activeCity && activeCity.id === option.id);
              return (
                <li
                  key={option.id}
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectCity(option);
                  }}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors ${
                    idx === cityHighlightIdx
                      ? "bg-rose-500/20 text-white"
                      : "text-slate-200 hover:bg-slate-800"
                  }`}
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{option.name}</p>
                    <p className="truncate text-[11px] text-slate-400">
                      {formatCityContext(option)}
                    </p>
                  </div>
                  {isSelected && <Check className="size-3.5 shrink-0 text-rose-400" aria-hidden />}
                </li>
              );
            })}
            {cityLoading && (
              <li className="px-2.5 py-1.5 text-[11px] text-slate-400">Recherche…</li>
            )}
          </ul>
        )}
        {cityDegraded && (
          <p className="text-[11px] text-amber-300/90">
            Autocomplétion en ligne indisponible : suggestions locales affichées.
          </p>
        )}
      </div>

      {/* Anchor & Radius controls */}
      <div className="flex flex-col gap-2 rounded-xl border border-slate-800/80 bg-slate-950/50 p-2.5">
        <div
          role="group"
          aria-label="Zone de recherche"
          className="flex flex-wrap gap-1.5"
        >
          <button
            type="button"
            aria-pressed={anchor === "city"}
            disabled={!activeCity}
            onClick={() => changeAnchor("city")}
            className={`inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              anchor === "city"
                ? "border-rose-500/60 bg-rose-500/20 text-rose-200"
                : "border-slate-700/80 bg-slate-900 text-slate-300 hover:text-white"
            }`}
          >
            <MapPin className="size-3" aria-hidden /> Ville
          </button>
          <button
            type="button"
            aria-pressed={anchor === "viewport"}
            disabled={!viewportCenter}
            onClick={() => changeAnchor("viewport")}
            className={`inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              anchor === "viewport"
                ? "border-rose-500/60 bg-rose-500/20 text-rose-200"
                : "border-slate-700/80 bg-slate-900 text-slate-300 hover:text-white"
            }`}
          >
            <Compass className="size-3" aria-hidden /> Zone visible
          </button>
          <button
            type="button"
            aria-pressed={anchor === "last_stop"}
            disabled={!lastStop}
            onClick={() => changeAnchor("last_stop")}
            className={`inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              anchor === "last_stop"
                ? "border-rose-500/60 bg-rose-500/20 text-rose-200"
                : "border-slate-700/80 bg-slate-900 text-slate-300 hover:text-white"
            }`}
          >
            <Navigation className="size-3" aria-hidden /> Dernier bar
          </button>
          <button
            type="button"
            aria-pressed={anchor === "geolocation"}
            onClick={() => {
              if (geoState === "granted" && geoPosition) changeAnchor("geolocation");
              else setGeoState("consent");
            }}
            className={`inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-colors ${
              anchor === "geolocation" && geoPosition
                ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-200"
                : "border-slate-700/80 bg-slate-900 text-slate-300 hover:text-white"
            }`}
          >
            <LocateFixed className="size-3" aria-hidden />
            {geoState === "locating" ? "Localisation…" : "Ma position"}
          </button>
        </div>

        {/* Explicit geolocation consent prompt */}
        {geoState === "consent" && (
          <div
            role="region"
            aria-label="Consentement géolocalisation"
            className="flex flex-col gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-100"
          >
            <p>
              Une position approximative (~110 m) est envoyée uniquement pendant ta recherche à
              l’API PubRush et aux services OpenStreetMap (Photon / Overpass). PubRush ne la stocke
              ni ne la met en cache ; la rétention des journaux réseau chez ces fournisseurs tiers
              reste soumise à leurs propres politiques.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="primary" onClick={requestGeolocation}>
                Autoriser pour cette session
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setGeoState("idle")}>
                Refuser
              </Button>
            </div>
          </div>
        )}

        {geoError && (
          <p role="status" className="text-[11px] text-amber-300">
            {geoError}
          </p>
        )}

        {/* Radius selector + Nearby search trigger */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Rayon de recherche">
            {RADIUS_OPTIONS.map((opt) => (
              <button
                key={opt.maxTravelTimeMinutes}
                type="button"
                aria-pressed={radiusMinutes === opt.maxTravelTimeMinutes}
                onClick={() => changeRadius(opt.maxTravelTimeMinutes)}
                className={`min-h-7 cursor-pointer rounded-md px-2 text-[11px] font-semibold transition-colors ${
                  radiusMinutes === opt.maxTravelTimeMinutes
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={visibleLoading || disabled || !anchorCoords}
            onClick={() => { autoQuery.current = ""; setSuggesting(false); void findNearby(); }}
            className="min-h-8 text-xs"
          >
            <LocateFixed size={13} aria-hidden />
            Explorer ({radiusOption.label})
          </Button>
        </div>
      </div>

      {/* Contextual text search form */}
      <form className="flex flex-wrap gap-2" onSubmit={event => { if (suggesting && suggestIndex >= 0 && visibleResults[suggestIndex]) { event.preventDefault(); selectSuggestion(visibleResults[suggestIndex]); } else void findByText(event); }}>
        <input
          aria-label="Nom du bar"
          placeholder={
            activeCity
              ? `Nom du bar à ${activeCity.name}…`
              : "Nom du bar ou quartier…"
          }
          className="pr-field flex-1"
          value={query}
          onChange={(event) => {
            invalidateSearch();
            autoQuery.current = event.target.value;
            setSuggesting(true);
            setSuggestIndex(-1);
            setQuery(event.target.value);
          }}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={suggesting && visibleResults.length > 0}
          aria-controls={suggesting && visibleResults.length > 0 ? venueListId : undefined}
          aria-activedescendant={suggesting && suggestIndex >= 0 && visibleResults[suggestIndex] ? `${venueListId}-${suggestIndex}` : undefined}
          onKeyDown={event => {
            if (event.key === "Escape") { autoQuery.current = ""; invalidateSearch(); setSuggesting(false); setSuggestIndex(-1); }
            if (!suggesting || !visibleResults.length) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setSuggestIndex(i => event.key === "ArrowDown" ? (i + 1) % visibleResults.length : (i <= 0 ? visibleResults.length - 1 : i - 1));
            }
          }}
          required
          minLength={2}
        />
        <Button type="submit" disabled={visibleLoading || disabled}>
          <Search size={14} aria-hidden />
          {visibleLoading && searchMode === "text" ? "Recherche…" : "Rechercher"}
        </Button>
      </form>

      {visibleError && (
        <p role="alert" className="text-xs text-rose-300">
          {visibleError}
        </p>
      )}
      {visibleProviderNotice && (
        <p
          role="status"
          className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-200"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" aria-hidden />
          <span>{visibleProviderNotice}</span>
        </p>
      )}
      {visibleSearched && !visibleResults.length && !visibleProviderNotice && (
        <RushyBanner
          state="searching"
          size={44}
          message="Aucun bar trouvé. Essaie d’élargir le rayon, de déplacer la carte ou de changer de mot-clé."
        />
      )}

      {suggesting && visibleResults.length > 0 && (
        <ul id={venueListId} role="listbox" aria-label="Suggestions d’établissements" className="grid gap-1">
          {visibleResults.slice(0, 3).map((venue, index) => {
            const unavailable = disabled || (disableDuplicates && selectedStops.some(stop => isSameVenue(stop, venue)));
            return <li key={getVenueKey(venue)} role="presentation">
              <button type="button" id={`${venueListId}-${index}`} role="option" aria-selected={suggestIndex === index} aria-disabled={unavailable} disabled={unavailable} onClick={() => selectSuggestion(venue)}
                className={`w-full min-h-11 rounded-lg px-3 py-2 text-left border border-slate-700 hover:bg-slate-800 ${suggestIndex === index ? "bg-slate-800 ring-1 ring-rose-400" : ""}`}>
                <span className="block text-sm font-bold">{venue.name}</span>
                <span className="block text-xs text-slate-300">{venue.stop_type === "bar" ? "Bar" : "Restauration"} · {[venue.street, venue.city].filter(Boolean).join(", ") || "Adresse indisponible"}</span>
              </button>
            </li>;
          })}
        </ul>
      )}
      {!suggesting && visibleResults.length > 0 && (
        <ul className="flex max-h-80 flex-col divide-y divide-slate-800/80 overflow-y-auto pr-1">
          {visibleResults.map((venue, index) => {
            const key = getVenueKey(venue);
            const alreadyAdded =
              disableDuplicates && selectedStops.some((stop) => isSameVenue(stop, venue));
            const isHighlighted = highlightedKey === key;
            const distMeters = anchorCoords
              ? Math.round(getHaversineDistanceKm(anchorCoords, venue) * 1000)
              : null;

            return (
              <li
                key={`${key}-${index}`}
                onMouseEnter={() => onHighlight?.(key)}
                onMouseLeave={() => onHighlight?.(null)}
                className={`flex items-center justify-between gap-2 rounded-lg px-2 py-2.5 transition-colors ${
                  isHighlighted ? "bg-slate-800/80" : ""
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate text-sm font-bold text-white">{venue.name}</p>
                    {alreadyAdded && (
                      <Badge variant="muted" className="shrink-0 text-[10px]">
                        Ajouté
                      </Badge>
                    )}
                  </div>
                  <p className="truncate text-xs text-slate-400">
                    {[
                      [venue.street, venue.city].filter(Boolean).join(", "),
                      venue.estimated_minutes != null
                        ? `≈ ${venue.estimated_minutes} min`
                        : distMeters != null
                          ? `≈ ${formatDistance(distMeters)}`
                          : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                {alreadyAdded && onRemoveVenue ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="shrink-0 text-rose-300 hover:bg-rose-500/15 hover:text-rose-200"
                    aria-label={`Retirer ${venue.name}`}
                    onClick={() => onRemoveVenue(venue)}
                  >
                    <Trash2 size={13} aria-hidden />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={disabled || alreadyAdded}
                    aria-label={`${action} ${venue.name}`}
                    onClick={() => onSelect(venue)}
                    className="shrink-0"
                  >
                    {alreadyAdded ? "Ajouté" : action}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
