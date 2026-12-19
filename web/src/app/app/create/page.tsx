"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CalendarDays,
  Check,
  Clock,
  Footprints,
  MapPin,
  Route,
  Search,
  Shield,
} from "lucide-react";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import PlanningMap from "@/components/planning/PlanningMap";
import RouteTimeline from "@/components/planning/RouteTimeline";
import VenueSearch, { type Venue } from "@/components/planning/VenueSearch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import type { CityOption } from "@/lib/barathon/citySearch";
import { request } from "@/lib/barathon/member";
import {
  buildStraightLineSegment,
  fetchWalkingRoutes,
  formatDistance,
  formatWalkingMinutes,
  getRouteSegmentKey,
  pruneExpiredWalkingSegments,
  ROUTE_REFRESH_MS,
  isSameVenue,
  optimizeStopOrder,
  summarizeRoute,
  type LatLng,
  type RoutePoint,
  type RouteSegment,
} from "@/lib/barathon/routing";
import type { BarathonDetail } from "@/lib/barathon/types";
import { localInputToUtcIso, parseLocalDateTimeValue } from "@/lib/dateTime";
import { sessionHeaders, WebApiError } from "@/lib/webSession";

type Stop = Venue & { key: number };
type Mode = NonNullable<BarathonDetail["invitation_mode"]>;
type MobileTab = "search" | "map" | "stops";

const STEPS = ["Configuration", "Parcours", "Récapitulatif"] as const;

const MODE_LABELS: Record<Mode, string> = {
  open_code: "Code ouvert",
  manual_approval: "Validation manuelle",
  closed: "Fermé",
};

export default function CreatePage() {
  return <MemberSpace>{(props) => <Planner {...props} />}</MemberSpace>;
}

function Planner({ user, onSessionLost }: MemberProps) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [mobileTab, setMobileTab] = useState<MobileTab>("search");
  const [name, setName] = useState("");
  const [start, setStart] = useState("");
  const [duration, setDuration] = useState(45);
  const [travel, setTravel] = useState(10);
  const [mode, setMode] = useState<Mode>("open_code");
  const [stops, setStops] = useState<Stop[]>([]);

  // Shared map & search state (RAM only for personal GPS)
  const [city, setCity] = useState<CityOption | null>(null);
  const [candidates, setCandidates] = useState<Venue[]>([]);
  const [viewportCenter, setViewportCenter] = useState<LatLng | null>(null);
  const [localPosition, setLocalPosition] = useState<LatLng | null>(null);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const [walkingSegments, setWalkingSegments] = useState<Record<string, RouteSegment>>({});

  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const mutation = useRef<AbortController | null>(null);
  const created = useRef(false);
  const nextKey = useRef(0);
  const routeSeqRef = useRef(0);
  const mobileTabRefs = useRef<Record<MobileTab, HTMLButtonElement | null>>({
    search: null,
    map: null,
    stops: null,
  });

  const MOBILE_TAB_ORDER: MobileTab[] = ["search", "map", "stops"];

  function handleMobileTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, current: MobileTab) {
    const idx = MOBILE_TAB_ORDER.indexOf(current);
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % MOBILE_TAB_ORDER.length;
    else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + MOBILE_TAB_ORDER.length) % MOBILE_TAB_ORDER.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = MOBILE_TAB_ORDER.length - 1;
    if (nextIdx < 0) return;
    event.preventDefault();
    const nextTab = MOBILE_TAB_ORDER[nextIdx];
    setMobileTab(nextTab);
    mobileTabRefs.current[nextTab]?.focus();
  }

  useEffect(() => () => mutation.current?.abort(), []);

  const routePoints = useMemo<RoutePoint[]>(
    () =>
      stops.map((stop) => ({
        id: String(stop.key),
        latitude: stop.latitude,
        longitude: stop.longitude,
        stopType: stop.stop_type,
      })),
    [stops],
  );

  // Fetch pedestrian routes via mutualized backend (openrouteservice + Haversine fallback)
  useEffect(() => {
    if (routePoints.length < 2) return;
    const seq = ++routeSeqRef.current;
    const controller = new AbortController();
    const loadRoutes = () => {
      setWalkingSegments(pruneExpiredWalkingSegments);
      void fetchWalkingRoutes(routePoints, {
        signal: controller.signal,
        getHeaders: () => sessionHeaders(new AbortController(), user.id),
      }).then((map) => {
        if (controller.signal.aborted || routeSeqRef.current !== seq) return;
        setWalkingSegments(map);
      });
    };
    const timer = window.setTimeout(loadRoutes, 150);
    const refresh = window.setInterval(loadRoutes, ROUTE_REFRESH_MS);
    const resume = () => { if (!document.hidden) loadRoutes(); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(refresh);
      document.removeEventListener("visibilitychange", resume);
      controller.abort();
    };
  }, [routePoints, user.id]);

  const segments = useMemo<RouteSegment[]>(() => {
    if (routePoints.length < 2) return [];
    return routePoints.slice(0, -1).map((from, i) => {
      const to = routePoints[i + 1];
      const key = getRouteSegmentKey(from, to);
      return walkingSegments[key] ?? buildStraightLineSegment(from, to);
    });
  }, [routePoints, walkingSegments]);

  const mapStops = useMemo(
    () => stops.map((stop) => ({ ...stop, id: stop.key })),
    [stops],
  );
  const summary = useMemo(() => summarizeRoute(segments), [segments]);
  const minutes = stops.length * duration + Math.max(0, stops.length - 1) * travel;
  const parsedStart = parseLocalDateTimeValue(start);
  const focusCenter = useMemo<LatLng | null>(
    () => (city ? { latitude: city.latitude, longitude: city.longitude } : null),
    [city],
  );

  function addVenue(venue: Venue) {
    setStops((previous) => {
      if (previous.length >= 50 || previous.some((s) => isSameVenue(s, venue))) {
        return previous;
      }
      const key = nextKey.current++;
      return [...previous, { ...venue, key }];
    });
  }

  function removeVenue(venue: { name: string; latitude: number; longitude: number }) {
    setStops((previous) => previous.filter((item) => !isSameVenue(item, venue)));
  }

  function removeStopById(id: string | number) {
    setStops((previous) => previous.filter((item) => String(item.key) !== String(id)));
  }

  function moveStop(fromIndex: number, toIndex: number) {
    setStops((previous) => {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= previous.length ||
        toIndex >= previous.length ||
        fromIndex === toIndex
      ) {
        return previous;
      }
      const copy = [...previous];
      const [moved] = copy.splice(fromIndex, 1);
      copy.splice(toIndex, 0, moved);
      return copy;
    });
  }

  function handleOptimize() {
    setStops((previous) => (previous.length >= 3 ? optimizeStopOrder(previous) : previous));
  }

  async function create() {
    if (mutation.current || unknown || created.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(true);
    setError("");
    try {
      const startIso = localInputToUtcIso(start);
      const endIso = new Date(new Date(startIso).getTime() + minutes * 60_000).toISOString();
      const item = await request<BarathonDetail>(
        "/barathons",
        controller,
        "POST",
        {
          name: name.trim(),
          start_datetime: startIso,
          end_datetime: endIso,
          max_time_in_bar_minutes: duration,
          travel_time_between_bars_minutes: travel,
          invitation_mode: mode,
          participant_user_ids: [],
          stops: stops.map(({ name: stopName, stop_type, latitude, longitude }, index) => ({
            name: stopName,
            stop_type,
            latitude,
            longitude,
            stop_order: index + 1,
          })),
        },
        user.id,
      );
      if (!Number.isInteger(item?.id)) throw new Error();
      created.current = true;
      router.replace(`/app/planned/${item.id}`);
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else if (err instanceof WebApiError && err.status >= 400 && err.status < 500 && err.status !== 408) {
        setError(err.message);
      } else {
        setUnknown(true);
        setError("Résultat de création incertain. Vérifie tes barathons avant toute nouvelle création.");
      }
    } finally {
      mutation.current = null;
      if (!created.current) setBusy(false);
    }
  }

  return (
    <main className="pr-content flex flex-col gap-4">
      {/* Header & step indicator */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            href="/app"
            className="inline-flex items-center gap-1 text-xs font-semibold text-rose-400 hover:text-rose-300"
          >
            <ArrowLeft size={13} aria-hidden /> Mes barathons
          </Link>
          <h1 className="pr-title mt-1">Créer un barathon</h1>
        </div>
        <ol aria-label="Étapes" className="flex flex-wrap items-center gap-1.5">
          {STEPS.map((label, index) => {
            const active = index === step;
            const done = index < step;
            return (
              <li
                key={label}
                aria-current={active ? "step" : undefined}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
                  active
                    ? "border-rose-500/50 bg-rose-500/15 text-rose-200"
                    : done
                      ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                      : "border-slate-800 bg-slate-900 text-slate-400"
                }`}
              >
                <span className="inline-flex size-4 items-center justify-center rounded-full bg-slate-950/60 text-[10px]">
                  {done ? <Check size={10} aria-hidden /> : index + 1}
                </span>
                <span className="hidden sm:inline">{label}</span>
              </li>
            );
          })}
        </ol>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
        >
          {error}
        </p>
      )}

      {/* Step 0: Configuration + contextual desktop preview */}
      {step === 0 && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <form
            className="pr-card flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              try {
                localInputToUtcIso(start);
              } catch (err) {
                setError(
                  err instanceof Error
                    ? err.message
                    : "Choisis une date et une heure de début valides.",
                );
                return;
              }
              setError("");
              setStep(1);
            }}
          >
            <label className="flex flex-col gap-1 text-sm font-medium text-slate-200">
              Nom du barathon
              <input
                className="pr-field"
                placeholder="Ex. Tournée du Marais"
                required
                maxLength={255}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <div className="flex flex-col gap-1">
              <label htmlFor="create-start-dt" className="text-sm font-medium text-slate-200">
                Date et heure de début
              </label>
              <DateTimePicker
                id="create-start-dt"
                required
                value={start}
                onChange={(val) => {
                  setStart(val);
                  if (error) setError("");
                }}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-sm font-medium text-slate-200">
                Durée / étape (min)
                <input
                  className="pr-field tabular-nums"
                  type="number"
                  min={1}
                  max={1440}
                  required
                  value={duration}
                  onChange={(event) => setDuration(event.target.valueAsNumber)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium text-slate-200">
                Trajet (min)
                <input
                  className="pr-field tabular-nums"
                  type="number"
                  min={0}
                  max={1440}
                  required
                  value={travel}
                  onChange={(event) => setTravel(event.target.valueAsNumber)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium text-slate-200">
                Mode d’admission
                <select
                  className="pr-field"
                  value={mode}
                  onChange={(event) => setMode(event.target.value as Mode)}
                >
                  <option value="open_code">Code ouvert</option>
                  <option value="manual_approval">Validation manuelle</option>
                  <option value="closed">Fermé</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-800/80 pt-3">
              <Button type="submit" variant="primary" disabled={!name.trim()}>
                Préparer le parcours
              </Button>
            </div>
          </form>

          {/* Contextual preview card */}
          <aside className="pr-card flex flex-col gap-3 border-slate-800/90 bg-slate-900/75 lg:sticky lg:top-20">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-rose-400">
                  Aperçu du barathon
                </p>
                <h2 className="mt-1 truncate text-lg font-black text-white">
                  {name.trim() || "Nouveau barathon"}
                </h2>
              </div>
              <Badge variant="upcoming">{MODE_LABELS[mode]}</Badge>
            </div>

            <dl className="flex flex-col gap-2.5 border-t border-slate-800/80 pt-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <dt className="flex items-center gap-1.5 text-slate-400">
                  <CalendarDays className="size-4 text-rose-400" aria-hidden /> Départ
                </dt>
                <dd className="text-right font-semibold text-slate-100 tabular-nums">
                  {parsedStart
                    ? parsedStart.toLocaleString("fr-FR", {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })
                    : "À définir"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="flex items-center gap-1.5 text-slate-400">
                  <Clock className="size-4 text-violet-400" aria-hidden /> Rythme
                </dt>
                <dd className="font-semibold text-slate-100 tabular-nums">
                  {Number.isFinite(duration) ? duration : 0} min / bar ·{" "}
                  {Number.isFinite(travel) ? travel : 0} min trajet
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="flex items-center gap-1.5 text-slate-400">
                  <Route className="size-4 text-amber-400" aria-hidden /> Étapes
                </dt>
                <dd className="font-semibold text-slate-100 tabular-nums">
                  {stops.length > 0 ? `${stops.length} sélectionnée${stops.length > 1 ? "s" : ""}` : "À choisir"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="flex items-center gap-1.5 text-slate-400">
                  <Shield className="size-4 text-slate-400" aria-hidden /> Accès
                </dt>
                <dd className="font-semibold text-slate-100">{MODE_LABELS[mode]}</dd>
              </div>
              {city && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="flex items-center gap-1.5 text-slate-400">
                    <MapPin className="size-4 text-emerald-400" aria-hidden /> Ville
                  </dt>
                  <dd className="font-semibold text-slate-100">{city.name}</dd>
                </div>
              )}
            </dl>

            <p className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-400">
              À l’étape suivante, choisis ta ville et compose ton parcours directement depuis la
              recherche ou la carte interactive.
            </p>
          </aside>
        </div>
      )}

      {/* Step 1: Map-centric route builder */}
      {step === 1 && (
        <div className="flex flex-col gap-3">
          {/* Mobile quick-switcher with full WAI-ARIA keyboard navigation */}
          <div
            role="tablist"
            aria-label="Vues de création du parcours"
            className="grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-900 p-1 lg:hidden"
          >
            <button
              ref={(el) => { mobileTabRefs.current.search = el; }}
              id="create-tab-search"
              type="button"
              role="tab"
              aria-selected={mobileTab === "search"}
              aria-controls="create-panel-search"
              tabIndex={mobileTab === "search" ? 0 : -1}
              onClick={() => setMobileTab("search")}
              onKeyDown={(e) => handleMobileTabKeyDown(e, "search")}
              className={`inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${
                mobileTab === "search" ? "bg-rose-500/20 text-rose-200" : "text-slate-400"
              }`}
            >
              <Search className="size-3.5" aria-hidden /> Recherche
            </button>
            <button
              ref={(el) => { mobileTabRefs.current.map = el; }}
              id="create-tab-map"
              type="button"
              role="tab"
              aria-selected={mobileTab === "map"}
              aria-controls="create-panel-map"
              tabIndex={mobileTab === "map" ? 0 : -1}
              onClick={() => setMobileTab("map")}
              onKeyDown={(e) => handleMobileTabKeyDown(e, "map")}
              className={`inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${
                mobileTab === "map" ? "bg-rose-500/20 text-rose-200" : "text-slate-400"
              }`}
            >
              <MapPin className="size-3.5" aria-hidden /> Carte
            </button>
            <button
              ref={(el) => { mobileTabRefs.current.stops = el; }}
              id="create-tab-stops"
              type="button"
              role="tab"
              aria-selected={mobileTab === "stops"}
              aria-controls="create-panel-stops"
              tabIndex={mobileTab === "stops" ? 0 : -1}
              onClick={() => setMobileTab("stops")}
              onKeyDown={(e) => handleMobileTabKeyDown(e, "stops")}
              className={`inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${
                mobileTab === "stops" ? "bg-rose-500/20 text-rose-200" : "text-slate-400"
              }`}
            >
              <Route className="size-3.5" aria-hidden /> Étapes ({stops.length})
            </button>
          </div>

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,430px)_minmax(0,1fr)]">
            {/* Left panel: Search & ordered timeline */}
            <div className="flex flex-col gap-4">
              <div
                id="create-panel-search"
                role="tabpanel"
                aria-labelledby="create-tab-search"
                className={mobileTab === "search" ? "block" : "hidden lg:block"}
              >
                <VenueSearch
                  onSessionLost={onSessionLost}
                  disabled={stops.length >= 50}
                  selectedStops={stops}
                  city={city}
                  onCityChange={setCity}
                  viewportCenter={viewportCenter}
                  onResultsChange={setCandidates}
                  onLocalPositionChange={setLocalPosition}
                  highlightedKey={highlightedKey}
                  onHighlight={setHighlightedKey}
                  onSelect={addVenue}
                  onRemoveVenue={removeVenue}
                />
              </div>

              <section
                id="create-panel-stops"
                role="tabpanel"
                aria-labelledby="create-tab-stops"
                className={`pr-card flex flex-col gap-3 ${
                  mobileTab === "stops" ? "flex" : "hidden lg:flex"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-white">
                    Ton parcours ({stops.length})
                  </h2>
                  <Badge variant="upcoming">
                    <Clock size={12} aria-hidden /> {minutes} min
                  </Badge>
                </div>

                <RouteTimeline
                  stops={mapStops}
                  segments={segments}
                  mode="edit"
                  highlightedKey={highlightedKey}
                  onHighlight={setHighlightedKey}
                  onMove={moveStop}
                  onRemove={(stop) => removeStopById(stop.id)}
                  onOptimize={handleOptimize}
                />
              </section>
            </div>

            {/* Prominent central/right sticky interactive map */}
            <div
              id="create-panel-map"
              role="tabpanel"
              aria-labelledby="create-tab-map"
              className={`${
                mobileTab === "map" ? "block" : "hidden lg:block"
              } lg:sticky lg:top-20`}
            >
              <PlanningMap
                stops={mapStops}
                candidates={candidates}
                segments={segments}
                focusCenter={focusCenter}
                localPosition={localPosition}
                highlightedKey={highlightedKey}
                editable
                heightClassName="h-[420px] lg:h-[620px]"
                onAddCandidate={addVenue}
                onRemoveStop={(stop) => removeStopById(stop.id)}
                onHighlight={setHighlightedKey}
                onViewportChange={setViewportCenter}
              />
            </div>
          </div>

          {/* Step navigation bar */}
          <div className="pr-card flex flex-wrap items-center justify-between gap-2">
            <Button type="button" onClick={() => setStep(0)}>
              Retour
            </Button>
            <div className="flex flex-wrap items-center gap-3">
              {stops.length >= 2 && (
                <span className="hidden items-center gap-1.5 text-xs text-slate-300 sm:inline-flex">
                  <Footprints className="size-3.5 text-rose-400" aria-hidden />
                  {summary.mode === "unavailable"
                    ? "Distance et durée indisponibles"
                    : summary.isPartial
                      ? `Partiel · ${formatDistance(summary.totalDistanceMeters)} · ${formatWalkingMinutes(summary.totalDurationMinutes)}`
                      : summary.mode === "walking"
                        ? `${formatDistance(summary.totalDistanceMeters)} · ${formatWalkingMinutes(summary.totalDurationMinutes)} (piéton)`
                        : `≈ ${formatDistance(summary.totalDistanceMeters)} · ${formatWalkingMinutes(summary.totalDurationMinutes)} (${
                            summary.mode === "mixed" ? "mixte" : "estimation"
                          })`}
                </span>
              )}
              <Button
                type="button"
                variant="primary"
                disabled={stops.length < 2}
                onClick={() => {
                  setError("");
                  setStep(2);
                }}
              >
                Voir le récapitulatif ({stops.length})
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Step 2: Recap + chronological timeline + map preview */}
      {step === 2 && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <section className="pr-card flex flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="truncate text-xl font-black text-white">{name}</h2>
                <p className="mt-1 text-sm text-slate-300">
                  {parsedStart ? parsedStart.toLocaleString("fr-FR") : "—"} · {minutes} min au total
                </p>
              </div>
              <Badge variant="upcoming">{MODE_LABELS[mode]}</Badge>
            </div>

            <RouteTimeline
              stops={mapStops}
              segments={segments}
              mode="readonly"
              highlightedKey={highlightedKey}
              onHighlight={setHighlightedKey}
            />

            <div className="flex flex-wrap justify-between gap-2 border-t border-slate-800/80 pt-3">
              {unknown ? (
                <Button asChild>
                  <Link href="/app">Vérifier mes barathons</Link>
                </Button>
              ) : (
                <Button type="button" disabled={busy} onClick={() => setStep(1)}>
                  Modifier le parcours
                </Button>
              )}
              <Button type="button" variant="primary" disabled={busy || unknown} onClick={create}>
                {busy ? "Création…" : "Confirmer la création"}
              </Button>
            </div>
          </section>

          <PlanningMap
            stops={mapStops}
            segments={segments}
            highlightedKey={highlightedKey}
            onHighlight={setHighlightedKey}
            heightClassName="h-[360px] lg:h-[460px]"
          />
        </div>
      )}
    </main>
  );
}
