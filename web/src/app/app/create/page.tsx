"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Check, Clock, Trash2 } from "lucide-react";
import GuestBarathonMap from "@/components/barathon/GuestBarathonMap";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import VenueSearch, { type Venue } from "@/components/planning/VenueSearch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { request } from "@/lib/barathon/member";
import type { BarathonDetail } from "@/lib/barathon/types";
import { localInputToUtcIso, parseLocalDateTimeValue } from "@/lib/dateTime";
import { WebApiError } from "@/lib/webSession";

type Stop = Venue & { key: number };
type Mode = NonNullable<BarathonDetail["invitation_mode"]>;

const STEPS = ["Configuration", "Parcours", "Récapitulatif"] as const;

export default function CreatePage() {
  return <MemberSpace>{props => <Planner {...props} />}</MemberSpace>;
}

function Planner({ user, onSessionLost }: MemberProps) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [start, setStart] = useState("");
  const [duration, setDuration] = useState(45);
  const [travel, setTravel] = useState(10);
  const [mode, setMode] = useState<Mode>("open_code");
  const [stops, setStops] = useState<Stop[]>([]);
  const routeStops = useMemo(
    () => stops.map((stop, index) => ({ ...stop, id: stop.key + 1, stop_order: index + 1, is_completed: false })),
    [stops],
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const mutation = useRef<AbortController | null>(null);
  const created = useRef(false);
  const nextKey = useRef(0);
  useEffect(() => () => mutation.current?.abort(), []);
  const minutes = stops.length * duration + Math.max(0, stops.length - 1) * travel;

  function move(index: number, offset: number) {
    setStops(previous => {
      const copy = [...previous];
      [copy[index], copy[index + offset]] = [copy[index + offset], copy[index]];
      return copy;
    });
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
          stops: stops.map(({ name, stop_type, latitude, longitude }, index) => ({
            name,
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
      else if (err instanceof WebApiError && err.status >= 400 && err.status < 500 && err.status !== 408) setError(err.message);
      else {
        setUnknown(true);
        setError("Résultat de création incertain. Vérifie tes barathons avant toute nouvelle création.");
      }
    } finally {
      mutation.current = null;
      if (!created.current) setBusy(false);
    }
  }

  const parsedStart = parseLocalDateTimeValue(start);

  return (
    <main className="pr-content grid content-start gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/app" className="inline-flex items-center gap-1 text-xs font-semibold text-rose-400 hover:text-rose-300">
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
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-950/60 text-[10px]">
                  {done ? <Check size={10} aria-hidden /> : index + 1}
                </span>
                <span className="hidden sm:inline">{label}</span>
              </li>
            );
          })}
        </ol>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
          {error}
        </p>
      )}

      {step === 0 && (
        <form
          className="pr-card grid max-w-2xl gap-4"
          onSubmit={event => {
            event.preventDefault();
            try {
              localInputToUtcIso(start);
            } catch (err) {
              setError(err instanceof Error ? err.message : "Choisis une date et une heure de début valides.");
              return;
            }
            setError("");
            setStep(1);
          }}
        >
          <label className="grid gap-1 text-sm font-medium text-slate-200">
            Nom du barathon
            <input
              className="pr-field"
              placeholder="Ex. Tournée du Marais"
              required
              maxLength={255}
              value={name}
              onChange={event => setName(event.target.value)}
            />
          </label>
          <div className="grid gap-1">
            <label htmlFor="create-start-dt" className="text-sm font-medium text-slate-200">
              Date et heure de début
            </label>
            <DateTimePicker
              id="create-start-dt"
              required
              value={start}
              onChange={val => {
                setStart(val);
                if (error) setError("");
              }}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-sm font-medium text-slate-200">
              Durée / étape (min)
              <input
                className="pr-field tabular-nums"
                type="number"
                min={1}
                max={1440}
                required
                value={duration}
                onChange={event => setDuration(event.target.valueAsNumber)}
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-slate-200">
              Trajet (min)
              <input
                className="pr-field tabular-nums"
                type="number"
                min={0}
                max={1440}
                required
                value={travel}
                onChange={event => setTravel(event.target.valueAsNumber)}
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-slate-200">
              Mode d’admission
              <select className="pr-field" value={mode} onChange={event => setMode(event.target.value as Mode)}>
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
      )}

      {step === 1 && (
        <div className="grid gap-4 md:grid-cols-2">
          <VenueSearch
            onSessionLost={onSessionLost}
            disabled={stops.length >= 50}
            onSelect={venue => {
              const key = nextKey.current++;
              setStops(previous => [...previous, { ...venue, key }]);
            }}
          />
          <section className="pr-card grid content-start gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-white">Ton parcours</h2>
              <Badge variant="upcoming">
                <Clock size={12} aria-hidden /> {minutes} min
              </Badge>
            </div>
            {!stops.length ? (
              <p className="text-sm text-slate-400">Ajoute au moins 2 établissements pour composer le parcours.</p>
            ) : (
              <ol className="divide-y divide-slate-800/80">
                {stops.map((stop, index) => (
                  <li key={stop.key} className="flex items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                    <span className="min-w-0 truncate text-sm font-semibold text-white">
                      <span className="mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-800 text-[11px] font-bold text-rose-300">
                        {index + 1}
                      </span>
                      {stop.name}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={index === 0}
                        onClick={() => move(index, -1)}
                        aria-label={`Monter ${stop.name}`}
                      >
                        <ArrowUp size={14} aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={index === stops.length - 1}
                        onClick={() => move(index, 1)}
                        aria-label={`Descendre ${stop.name}`}
                      >
                        <ArrowDown size={14} aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-rose-300 hover:bg-rose-500/15 hover:text-rose-200"
                        onClick={() => setStops(previous => previous.filter(item => item.key !== stop.key))}
                        aria-label={`Retirer ${stop.name}`}
                      >
                        <Trash2 size={14} aria-hidden />
                      </Button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            <div className="flex flex-wrap justify-between gap-2 border-t border-slate-800/80 pt-3">
              <Button type="button" onClick={() => setStep(0)}>Retour</Button>
              <Button
                type="button"
                variant="primary"
                disabled={stops.length < 2}
                onClick={() => { setError(""); setStep(2); }}
              >
                Voir le récapitulatif
              </Button>
            </div>
          </section>
          {routeStops.length > 0 && (
            <div className="md:col-span-2">
              <GuestBarathonMap planning stops={routeStops} currentStopId={null} friendsLocations={{}} localPosition={null} />
            </div>
          )}
        </div>
      )}

      {step === 2 && (
        <section className="pr-card grid max-w-2xl gap-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-xl font-black text-white">{name}</h2>
              <p className="mt-1 text-sm text-slate-300">
                {parsedStart ? parsedStart.toLocaleString("fr-FR") : "—"} · {minutes} min estimées
              </p>
            </div>
            <Badge variant="upcoming">
              {mode === "open_code" ? "Code ouvert" : mode === "closed" ? "Fermé" : "Validation manuelle"}
            </Badge>
          </div>
          <ol className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-950/60 px-3">
            {stops.map((stop, idx) => (
              <li key={stop.key} className="flex items-center gap-2.5 py-2 text-sm text-slate-100">
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-800 text-[11px] font-bold text-rose-300">
                  {idx + 1}
                </span>
                <span className="truncate font-medium">{stop.name}</span>
              </li>
            ))}
          </ol>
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
      )}
    </main>
  );
}
