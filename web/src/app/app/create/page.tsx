"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import GuestBarathonMap from "@/components/barathon/GuestBarathonMap";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import { request } from "@/lib/barathon/member";
import type { BarathonDetail } from "@/lib/barathon/types";
import { WebApiError } from "@/lib/webSession";
import VenueSearch, { type Venue } from "@/components/planning/VenueSearch";

type Stop = Venue & { key: number };
type Mode = NonNullable<BarathonDetail["invitation_mode"]>;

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
  const routeStops = useMemo(() => stops.map((stop, index) => ({ ...stop, id: stop.key + 1, stop_order: index + 1, is_completed: false })), [stops]);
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
    setBusy(true); setError("");
    try {
      const item = await request<BarathonDetail>("/barathons", controller, "POST", {
        name: name.trim(), start_datetime: new Date(start).toISOString(),
        end_datetime: new Date(new Date(start).getTime() + minutes * 60_000).toISOString(),
        max_time_in_bar_minutes: duration, travel_time_between_bars_minutes: travel,
        invitation_mode: mode, participant_user_ids: [],
        stops: stops.map(({ name, stop_type, latitude, longitude }, index) => ({ name, stop_type, latitude, longitude, stop_order: index + 1 })),
      }, user.id);
      if (!Number.isInteger(item?.id)) throw new Error();
      created.current = true;
      router.replace(`/app/planned/${item.id}`);
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else if (err instanceof WebApiError && err.status >= 400 && err.status < 500 && err.status !== 408) setError(err.message);
      else { setUnknown(true); setError("Résultat de création incertain. Vérifie tes barathons avant toute nouvelle création."); }
    } finally { mutation.current = null; if (!created.current) setBusy(false); }
  }
  return <main className="pr-content grid content-start gap-5">
    <Link href="/app" className="text-rose-400">← Mes barathons</Link>
    <h1 className="pr-title">Créer un barathon</h1>
    <p className="text-slate-300">{["Configuration", "Parcours", "Récapitulatif"][step]} · {step + 1}/3</p>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {step === 0 && <form className="pr-card grid gap-4" onSubmit={event => { event.preventDefault(); setStep(1); }}>
      <label>Nom du barathon<input className="pr-field mt-1" required maxLength={255} value={name} onChange={event => setName(event.target.value)} /></label>
      <label>Date et heure de début<input className="pr-field mt-1" type="datetime-local" required value={start} onChange={event => setStart(event.target.value)} /></label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label>Durée par étape (min)<input className="pr-field mt-1" type="number" min={1} max={1440} required value={duration} onChange={event => setDuration(event.target.valueAsNumber)} /></label>
        <label>Trajet entre étapes (min)<input className="pr-field mt-1" type="number" min={0} max={1440} required value={travel} onChange={event => setTravel(event.target.valueAsNumber)} /></label>
      </div>
      <label>Mode d’admission<select className="pr-field mt-1" value={mode} onChange={event => setMode(event.target.value as Mode)}>
        <option value="open_code">Code ouvert</option><option value="manual_approval">Validation manuelle</option><option value="closed">Fermé</option>
      </select></label>
      <button className="pr-button pr-primary" disabled={!name.trim()}>Préparer le parcours</button>
    </form>}
    {step === 1 && <div className="grid gap-5 md:grid-cols-2">
      <VenueSearch onSessionLost={onSessionLost} disabled={stops.length >= 50} onSelect={venue => {
        const key = nextKey.current++;
        setStops(previous => [...previous, { ...venue, key }]);
      }} />
      <section className="pr-card grid content-start gap-4">
        <h2 className="text-xl font-bold">Ton parcours</h2>
        <ol className="grid gap-3">{stops.map((stop, index) => <li key={stop.key} className="grid gap-2 border-b border-slate-800 pb-3">
          <p className="font-bold">{index + 1}. {stop.name}</p>
          <div className="flex flex-wrap gap-2">
            <button className="pr-button" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Monter ${stop.name}`}>↑</button>
            <button className="pr-button" disabled={index === stops.length - 1} onClick={() => move(index, 1)} aria-label={`Descendre ${stop.name}`}>↓</button>
            <button className="pr-button" onClick={() => setStops(previous => previous.filter(item => item.key !== stop.key))}>Retirer {stop.name}</button>
          </div>
        </li>)}</ol>
        <p className="text-slate-300">{minutes} min estimées</p>
        <button className="pr-button pr-primary" disabled={stops.length < 2} onClick={() => { setError(""); setStep(2); }}>Voir le récapitulatif</button>
        <button className="pr-button" onClick={() => setStep(0)}>Retour</button>
      </section>
      {routeStops.length > 0 && <div className="md:col-span-2"><GuestBarathonMap planning stops={routeStops} currentStopId={null} friendsLocations={{}} localPosition={null} /></div>}
    </div>}
    {step === 2 && <section className="pr-card grid gap-4">
      <h2 className="text-xl font-bold">{name}</h2>
      <p>{new Date(start).toLocaleString("fr-FR")} · {minutes} min estimées</p>
      <p>Admission : {mode === "open_code" ? "Code ouvert" : mode === "closed" ? "Fermé" : "Validation manuelle"}</p>
      <ol className="list-decimal pl-5">{stops.map(stop => <li key={stop.key}>{stop.name}</li>)}</ol>
      <button disabled={busy || unknown} className="pr-button pr-primary" onClick={create}>{busy ? "Création…" : "Confirmer la création"}</button>
      {unknown ? <Link className="pr-button" href="/app">Vérifier mes barathons</Link> : <button disabled={busy} className="pr-button" onClick={() => setStep(1)}>Modifier le parcours</button>}
    </section>}
  </main>;
}
