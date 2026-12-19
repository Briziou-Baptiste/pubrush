"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { invitationMessage, shareInvitation } from "@/lib/barathon/invitationMessage";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  CalendarDays,
  Clock,
  Copy,
  KeyRound,
  Play,
  Plus,
  Route,
  Share2,
  ShieldCheck,
  Users,
} from "lucide-react";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import PlanningMap from "@/components/planning/PlanningMap";
import RouteTimeline from "@/components/planning/RouteTimeline";
import VenueSearch, { type Venue } from "@/components/planning/VenueSearch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { request } from "@/lib/barathon/member";
import {
  buildStraightLineSegment,
  fetchWalkingRoutes,
  getRouteSegmentKey,
  pruneExpiredWalkingSegments,
  ROUTE_REFRESH_MS,
  type RoutePoint,
  type LatLng,
  type RouteSegment,
} from "@/lib/barathon/routing";
import type { BarathonDetail } from "@/lib/barathon/types";
import { formatFrDateTime, formatLocalInputValue, localInputToUtcIso } from "@/lib/dateTime";
import { sessionHeaders, WebApiError } from "@/lib/webSession";

type StartConfig = {
  participants: { user_id: number; username: string }[];
  roles: { id: number; name: string; description?: string }[];
};

export default function PlannedPage() {
  const { id } = useParams<{ id: string }>();
  return <MemberSpace>{(props) => <Planned key={id} id={id} {...props} />}</MemberSpace>;
}

function Planned({ id, user, onSessionLost }: MemberProps & { id: string }) {
  const router = useRouter();
  const [detail, setDetail] = useState<BarathonDetail>();
  const [date, setDate] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [startConfig, setStartConfig] = useState<StartConfig>();
  const [assignments, setAssignments] = useState<Record<number, number>>({});
  const [targetStop, setSearchTarget] = useState<number | "add" | null>(null);
  const [localPosition, setLocalPosition] = useState<LatLng | null>(null);
  const [viewportCenter, setViewportCenter] = useState<LatLng | null>(null);
  function setTargetStop(target: number | "add" | null) {
    setLocalPosition(null);
    setSearchTarget(target);
  }
  const [confirmStart, setConfirmStart] = useState<"simple" | "roles" | null>(null);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const [walkingSegments, setWalkingSegments] = useState<Record<string, RouteSegment>>({});
  const startTriggerRef = useRef<HTMLButtonElement | null>(null);
  const active = useRef<AbortController | null>(null);
  const routeSeqRef = useRef(0);

  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    request<BarathonDetail>(`/barathons/${id}`, controller)
      .then((item) => {
        if (!current) return;
        setDetail(item);
        setDate(formatLocalInputValue(item.start_datetime));
      })
      .catch((err) => {
        if (!current) return;
        if (err instanceof WebApiError && err.status === 401) onSessionLost();
        else setError("Impossible de charger ce barathon.");
      });
    return () => {
      current = false;
      controller.abort();
      active.current?.abort();
    };
  }, [id, revision, onSessionLost]);

  const orderedStops = useMemo(
    () => (detail ? [...detail.stops].sort((a, b) => a.stop_order - b.stop_order) : []),
    [detail],
  );

  const routePoints = useMemo<RoutePoint[]>(
    () =>
      orderedStops.map((s) => ({
        id: String(s.id),
        latitude: s.latitude,
        longitude: s.longitude,
        stopType: s.stop_type,
      })),
    [orderedStops],
  );

  useEffect(() => {
    if (routePoints.length < 2) return;
    const seq = ++routeSeqRef.current;
    const controller = new AbortController();
    const stopIds = orderedStops.map((s) => Number(s.id)).filter((n) => Number.isFinite(n));
    const barathonIdNum = Number(id);
    const loadRoutes = () => {
      setWalkingSegments(pruneExpiredWalkingSegments);
      void fetchWalkingRoutes(routePoints, {
        signal: controller.signal,
        getHeaders: () => sessionHeaders(new AbortController(), user.id),
        barathonId: Number.isFinite(barathonIdNum) ? barathonIdNum : undefined,
        stopIds: stopIds.length === routePoints.length ? stopIds : undefined,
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
  }, [routePoints, orderedStops, id, user.id]);

  const segments = useMemo<RouteSegment[]>(() => {
    if (routePoints.length < 2) return [];
    return routePoints.slice(0, -1).map((from, i) => {
      const to = routePoints[i + 1];
      const key = getRouteSegmentKey(from, to);
      return walkingSegments[key] ?? buildStraightLineSegment(from, to);
    });
  }, [routePoints, walkingSegments]);

  async function loadStartConfig() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const config = await request<StartConfig>(`/barathons/${id}/start-config`, controller);
      setStartConfig(config);
      setAssignments({});
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else setError("Impossible de charger les rôles.");
    } finally {
      active.current = null;
      setBusy(false);
    }
  }

  async function start(withRoles = false) {
    if (active.current || !detail) return;
    setConfirmStart(null);
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const data =
        withRoles && startConfig
          ? {
              assignments: startConfig.participants.map((p) => ({
                user_id: p.user_id,
                role_id: assignments[p.user_id],
              })),
            }
          : undefined;
      await request(
        `/barathons/${id}/${withRoles ? "assign-roles-and-start" : "start"}`,
        controller,
        "POST",
        data,
        user.id,
      );
      router.replace(`/app/active/${id}`);
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else {
        setError("Démarrage non confirmé. L’état est actualisé.");
        setRevision((value) => value + 1);
      }
    } finally {
      active.current = null;
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (active.current || !date) return;
    let startIso: string;
    try {
      startIso = localInputToUtcIso(date);
    } catch (err) {
      setNotice("");
      setError(err instanceof Error ? err.message : "Date et heure invalides.");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await request<BarathonDetail>(
        `/barathons/${id}/start-datetime`,
        controller,
        "PATCH",
        { start_datetime: startIso },
        user.id,
      );
      setDetail(updated);
      setDate(formatLocalInputValue(updated.start_datetime));
      setNotice("Date modifiée.");
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else {
        setError("Impossible de confirmer la modification. Les données sont actualisées.");
        setDetail(undefined);
        setRevision((value) => value + 1);
      }
    } finally {
      active.current = null;
      setBusy(false);
    }
  }

  async function changeStop(venue: Venue) {
    if (active.current || targetStop === null) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    const route = targetStop === "add" ? "add" : `${targetStop}/replace`;
    const { name, latitude, longitude, stop_type } = venue;
    try {
      await request(
        `/barathons/${id}/stops/${route}?planned_only=true`,
        controller,
        "POST",
        {
          name,
          latitude,
          longitude,
          stop_type,
          ...(targetStop === "add"
            ? { position: "at_end" }
            : { reason: "Modification du parcours planifié" }),
        },
        user.id,
      );
      setNotice("Parcours modifié.");
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else setError("Impossible de confirmer la modification. Les données sont actualisées.");
    } finally {
      active.current = null;
      setBusy(false);
      setTargetStop(null);
      setDetail(undefined);
      setRevision((value) => value + 1);
    }
  }

  async function share() {
    if (!detail?.join_code) return;
    try {
      const current = await request<BarathonDetail>(`/barathons/${id}`, new AbortController());
      if (current.status !== "planned" || current.invitation_mode === "closed" || !current.join_code || current.created_by_user_id !== user.id) throw new Error();
      const url = new URL(`/join/${encodeURIComponent(current.join_code)}`, window.location.origin).href;
      const organizer = current.participants?.find(p => p.user.id === current.created_by_user_id)?.user.username;
      const text = invitationMessage({ title: current.name, organizer, date: current.start_datetime, url });
      if (await shareInvitation(current.name, text) === "copied") setNotice("Message d’invitation copié.");
    } catch {
      setNotice("Utilise le lien d’invitation ci-dessous pour le partager.");
    }
  }

  const canManage = detail && detail.status === "planned" && detail.created_by_user_id === user.id;

  return (
    <main className="pr-content flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <Link
            href="/app"
            className="inline-flex items-center gap-1 text-xs font-semibold text-rose-400 hover:text-rose-300"
          >
            <ArrowLeft size={13} aria-hidden /> Mes barathons
          </Link>
          <h1 className="pr-title mt-1 truncate">{detail?.name ?? "Barathon planifié"}</h1>
          {detail && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-300">
              <Badge variant="upcoming">
                <CalendarDays size={12} aria-hidden /> {formatFrDateTime(detail.start_datetime)}
              </Badge>
              <Badge variant="muted">
                <Clock size={12} aria-hidden /> {detail.max_time_in_bar_minutes} min / bar ·{" "}
                {detail.travel_time_between_bars_minutes} min trajet
              </Badge>
              <Badge variant="muted">
                <Route size={12} aria-hidden /> {orderedStops.length} étape
                {orderedStops.length > 1 ? "s" : ""}
              </Badge>
            </div>
          )}
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void loadStartConfig()}
            >
              <ShieldCheck size={14} aria-hidden /> Rôles
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={(event) => {
                startTriggerRef.current = event.currentTarget;
                setConfirmStart("simple");
              }}
            >
              <Play size={14} aria-hidden /> Démarrer le barathon
            </Button>
          </div>
        )}
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
        >
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200"
        >
          {notice}
        </p>
      )}
      {!detail && !error && (
        <p role="status" className="text-sm text-slate-400">
          Chargement…
        </p>
      )}

      {canManage && (
        <>
          {startConfig && (
            <section className="pr-card flex flex-col gap-3 border-violet-500/35 bg-violet-500/5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-bold text-white">
                  <ShieldCheck size={16} className="text-violet-400" aria-hidden /> Attribution des
                  rôles
                </h2>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setStartConfig(undefined)}
                >
                  Fermer
                </Button>
              </div>
              {startConfig.roles.length < startConfig.participants.length ? (
                <p className="text-sm text-amber-200">
                  Pas assez de rôles disponibles pour tous les participants.
                </p>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {startConfig.participants.map((p) => (
                      <label
                        key={p.user_id}
                        className="flex flex-col gap-1 text-sm font-medium text-slate-200"
                      >
                        {p.username}
                        <select
                          className="pr-field"
                          value={assignments[p.user_id] ?? ""}
                          disabled={busy}
                          onChange={(event) =>
                            setAssignments((prev) => ({
                              ...prev,
                              [p.user_id]: Number(event.target.value),
                            }))
                          }
                        >
                          <option value="">Choisir un rôle</option>
                          {startConfig.roles.map((role) => (
                            <option
                              key={role.id}
                              value={role.id}
                              disabled={Object.entries(assignments).some(
                                ([uid, val]) => Number(uid) !== p.user_id && val === role.id,
                              )}
                            >
                              {role.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={
                        busy ||
                        startConfig.participants.some((p) => !assignments[p.user_id]) ||
                        new Set(Object.values(assignments)).size !== startConfig.participants.length
                      }
                      onClick={(event) => {
                        startTriggerRef.current = event.currentTarget;
                        setConfirmStart("roles");
                      }}
                    >
                      <Play size={14} aria-hidden /> Démarrer avec les rôles
                    </Button>
                  </div>
                </>
              )}
            </section>
          )}

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
            {/* Left column on desktop & first on mobile: DOM order matches visual order
                for logical keyboard Tab navigation on every viewport. */}
            <div className="flex flex-col gap-4">
              <Tabs defaultValue="schedule" className="pr-card">
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="schedule">
                    <CalendarDays size={13} aria-hidden /> Planification
                  </TabsTrigger>
                  <TabsTrigger value="invites">
                    <KeyRound size={13} aria-hidden /> Invitations
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="schedule">
                  <form className="flex flex-col gap-3" onSubmit={save}>
                    <div className="flex flex-col gap-1">
                      <label htmlFor="planned-start-dt" className="text-xs font-semibold text-slate-300">
                        Date et heure de début (heure locale)
                      </label>
                      <DateTimePicker
                        id="planned-start-dt"
                        required
                        disabled={busy}
                        value={date}
                        onChange={setDate}
                      />
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" size="sm" variant="primary" disabled={busy || !date}>
                        Enregistrer la date
                      </Button>
                    </div>
                  </form>
                </TabsContent>

                <TabsContent value="invites" className="flex flex-col gap-3">
                  {detail.invitation_mode !== "closed" && detail.join_code ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                          Code d’invitation
                        </p>
                        <Link
                          className="font-mono text-base font-bold tracking-wider text-amber-200 hover:underline"
                          href={`/join/${encodeURIComponent(detail.join_code)}`}
                        >
                          {detail.join_code}
                        </Link>
                      </div>
                      <Button type="button" size="sm" variant="invite" onClick={() => void share()}>
                        {typeof navigator !== "undefined" && "share" in navigator ? (
                          <Share2 size={14} aria-hidden />
                        ) : (
                          <Copy size={14} aria-hidden />
                        )}
                        Partager
                      </Button>
                    </div>
                  ) : (
                    <p className="text-sm text-slate-400">
                      Invitations fermées pour ce barathon.
                    </p>
                  )}
                  <Button asChild size="sm" variant="outline" className="w-full justify-center">
                    <Link href={`/participants?barathon=${id}&from=planned`}>
                      <Users size={14} aria-hidden /> Participants et admissions
                    </Link>
                  </Button>
                </TabsContent>
              </Tabs>

              <section className="pr-card flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-base font-bold text-white">
                    <Route size={16} className="text-rose-400" aria-hidden /> Parcours
                  </h2>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || detail.stops.length >= 50}
                    onClick={() => setTargetStop("add")}
                  >
                    <Plus size={14} aria-hidden /> Ajouter une étape
                  </Button>
                </div>
                <RouteTimeline
                  stops={orderedStops}
                  segments={segments}
                  mode="planned"
                  busy={busy}
                  highlightedKey={highlightedKey}
                  onHighlight={setHighlightedKey}
                  onReplace={(stop) => setTargetStop(Number(stop.id))}
                />
              </section>
            </div>

            {/* Right column on desktop: Large sticky map */}
            <div className="lg:sticky lg:top-20">
              <PlanningMap
                stops={orderedStops}
                segments={segments}
                localPosition={targetStop !== null ? localPosition : null}
                onViewportChange={setViewportCenter}
                highlightedKey={highlightedKey}
                onHighlight={setHighlightedKey}
                heightClassName="h-[340px] sm:h-[400px] lg:h-[580px]"
              />
            </div>
          </div>

          {targetStop !== null && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-300">
                  {targetStop === "add"
                    ? "Ajouter une nouvelle étape"
                    : "Choisir un bar de remplacement"}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setTargetStop(null)}
                >
                  Annuler
                </Button>
              </div>
              <VenueSearch
                key={String(targetStop)}
                viewportCenter={viewportCenter}
                onLocalPositionChange={setLocalPosition}
                onSessionLost={onSessionLost}
                disabled={busy}
                disableDuplicates={targetStop === "add"}
                selectedStops={orderedStops}
                action={targetStop === "add" ? "Ajouter" : "Choisir"}
                onSelect={changeStop}
              />
            </div>
          )}

          <Dialog
            open={confirmStart !== null}
            onOpenChange={(open) => {
              if (!open) setConfirmStart(null);
            }}
          >
            <DialogContent
              onCloseAutoFocus={(event) => {
                const target = startTriggerRef.current;
                if (target && target.isConnected) {
                  event.preventDefault();
                  target.focus();
                }
              }}
            >
              <DialogHeader>
                <DialogTitle>Démarrer le barathon ?</DialogTitle>
                <DialogDescription>
                  {confirmStart === "roles"
                    ? "Les rôles sélectionnés seront attribués et le suivi temps réel démarrera immédiatement."
                    : "Le barathon passera en mode actif pour tous les participants."}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setConfirmStart(null)}>
                  Annuler
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={busy}
                  onClick={() => void start(confirmStart === "roles")}
                >
                  <Play size={14} aria-hidden /> Confirmer le départ
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}

      {detail?.status === "started" && (
        <div>
          <Button asChild size="sm" variant="primary">
            <Link href={`/app/active/${id}`}>
              <Play size={15} aria-hidden /> Reprendre le barathon
            </Link>
          </Button>
        </div>
      )}

      {detail && detail.status !== "started" && !canManage && (
        <p role="alert" className="text-sm text-rose-300">
          La planification est réservée au créateur d’un barathon planifié.
        </p>
      )}
    </main>
  );
}
