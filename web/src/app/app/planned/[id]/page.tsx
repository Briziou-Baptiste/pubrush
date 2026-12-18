"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import { request } from "@/lib/barathon/member";
import type { BarathonDetail } from "@/lib/barathon/types";
import { WebApiError } from "@/lib/webSession";
import VenueSearch, { type Venue } from "@/components/planning/VenueSearch";

type StartConfig = { participants: {user_id: number; username: string}[]; roles: {id:number; name:string; description?: string}[] };

function localDate(value?: string | null) {
  if (!value) return "";
  const date = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : value + "Z");
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export default function PlannedPage() {
  const { id } = useParams<{ id: string }>();
  return <MemberSpace>{props => <Planned key={id} id={id} {...props} />}</MemberSpace>;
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
  const [targetStop, setTargetStop] = useState<number | "add" | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    request<BarathonDetail>(`/barathons/${id}`, controller).then(item => {
      if (!current) return;
      setDetail(item); setDate(localDate(item.start_datetime));
    }).catch(err => {
      if (!current) return;
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else setError("Impossible de charger ce barathon.");
    });
    return () => { current = false; controller.abort(); active.current?.abort(); };
  }, [id, revision, onSessionLost]);
  async function loadStartConfig() {
    if (active.current) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setError("");
    try {
      const config = await request<StartConfig>(`/barathons/${id}/start-config`, controller);
      setStartConfig(config); setAssignments({});
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else setError("Impossible de charger les rôles.");
    } finally { active.current = null; setBusy(false); }
  }
  async function start(withRoles = false) {
    if (active.current || !detail || !window.confirm("Démarrer ce barathon maintenant ?")) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setError("");
    try {
      const data = withRoles && startConfig ? { assignments: startConfig.participants.map(p => ({ user_id: p.user_id, role_id: assignments[p.user_id] })) } : undefined;
      await request(`/barathons/${id}/${withRoles ? "assign-roles-and-start" : "start"}`, controller, "POST", data, user.id);
      router.replace(`/app/active/${id}`);
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else { setError("Démarrage non confirmé. L’état est actualisé."); setRevision(value => value + 1); }
    } finally { active.current = null; setBusy(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError(""); setNotice("");
    try {
      const updated = await request<BarathonDetail>(`/barathons/${id}/start-datetime`, controller, "PATCH", { start_datetime: new Date(date).toISOString() }, user.id);
      setDetail(updated); setDate(localDate(updated.start_datetime)); setNotice("Date modifiée.");
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else { setError("Impossible de confirmer la modification. Les données sont actualisées."); setDetail(undefined); setRevision(value => value + 1); }
    } finally { active.current = null; setBusy(false); }
  }
  async function changeStop(venue: Venue) {
    if (active.current || targetStop === null) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError(""); setNotice("");
    const route = targetStop === "add" ? "add" : `${targetStop}/replace`;
    const { name, latitude, longitude, stop_type } = venue;
    try {
      await request(`/barathons/${id}/stops/${route}?planned_only=true`, controller, "POST", {
        name, latitude, longitude, stop_type,
        ...(targetStop === "add" ? { position: "at_end" } : { reason: "Modification du parcours planifié" }),
      }, user.id);
      setNotice("Parcours modifié.");
    } catch (err) {
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else setError("Impossible de confirmer la modification. Les données sont actualisées.");
    } finally {
      active.current = null;
      setBusy(false); setTargetStop(null); setDetail(undefined); setRevision(value => value + 1);
    }
  }
  async function share() {
    if (!detail?.join_code) return;
    const url = new URL(`/join/${encodeURIComponent(detail.join_code)}`, window.location.origin).href;
    try {
      if (navigator.share) await navigator.share({ title: detail.name, url });
      else { await navigator.clipboard.writeText(url); setNotice("Lien copié."); }
    } catch { setNotice("Utilise le lien d’invitation ci-dessous pour le partager."); }
  }
  return <main className="pr-content grid content-start gap-5">
    <Link href="/app" className="text-rose-400">← Mes barathons</Link>
    <h1 className="pr-title">{detail?.name ?? "Barathon planifié"}</h1>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!detail && !error && <p role="status">Chargement…</p>}
    {detail && detail.status === "planned" && detail.created_by_user_id === user.id && <>
      <section className="pr-card grid gap-3">
        <h2 className="text-xl font-bold">Départ</h2>
        <div className="flex flex-wrap gap-2">
          <button className="pr-button pr-primary" disabled={busy} onClick={() => void start()}>Démarrer le barathon</button>
          <button className="pr-button" disabled={busy} onClick={() => void loadStartConfig()}>Attribuer les rôles</button>
        </div>
        {startConfig && <div className="grid gap-3">
          {startConfig.roles.length < startConfig.participants.length ? <p>Pas assez de rôles disponibles pour tous les participants.</p> : <>
            {startConfig.participants.map(p => <label key={p.user_id}>{p.username}<select className="pr-field mt-1" value={assignments[p.user_id] ?? ""} disabled={busy} onChange={event => setAssignments(prev => ({ ...prev, [p.user_id]: Number(event.target.value) }))}>
              <option value="">Choisir un rôle</option>{startConfig.roles.map(role => <option key={role.id} value={role.id} disabled={Object.entries(assignments).some(([id, value]) => Number(id) !== p.user_id && value === role.id)}>{role.name}</option>)}
            </select></label>)}
            <button className="pr-button pr-primary" disabled={busy || startConfig.participants.some(p => !assignments[p.user_id]) || new Set(Object.values(assignments)).size !== startConfig.participants.length} onClick={() => void start(true)}>Démarrer avec les rôles</button>
          </>}
          <button className="pr-button" disabled={busy} onClick={() => setStartConfig(undefined)}>Annuler l’attribution</button>
        </div>}
      </section>
      <form className="pr-card grid gap-4" onSubmit={save}>
        <h2 className="text-xl font-bold">Planification</h2>
        <label>Date et heure de début<input type="datetime-local" className="pr-field mt-1" required value={date} onChange={event => setDate(event.target.value)} /></label>
        <button className="pr-button pr-primary" disabled={busy}>Enregistrer la date</button>
      </form>
      <section className="pr-card grid gap-3">
        <h2 className="text-xl font-bold">Parcours</h2>
        <p>Étape : {detail.max_time_in_bar_minutes} min · Trajet : {detail.travel_time_between_bars_minutes} min</p>
        <ol className="list-decimal pl-5">{[...detail.stops].sort((a, b) => a.stop_order - b.stop_order).map(stop => <li key={stop.id} className="py-2"><span>{stop.name}</span> <button className="pr-button ml-2" disabled={busy} onClick={() => setTargetStop(stop.id)}>Remplacer {stop.name}</button></li>)}</ol>
        <button className="pr-button" disabled={busy || detail.stops.length >= 50} onClick={() => setTargetStop("add")}>Ajouter une étape</button>
      </section>
      {targetStop !== null && <>
        <button className="pr-button" disabled={busy} onClick={() => setTargetStop(null)}>Annuler la modification du parcours</button>
        <VenueSearch onSessionLost={onSessionLost} disabled={busy} action={targetStop === "add" ? "Ajouter" : "Choisir"} onSelect={changeStop} />
      </>}
      <section className="pr-card grid gap-3">
        <h2 className="text-xl font-bold">Invitations</h2>
        {detail.invitation_mode !== "closed" && detail.join_code ? <>
          <Link className="text-amber-300 underline" href={`/join/${encodeURIComponent(detail.join_code)}`}>Invitation · {detail.join_code}</Link>
          <button className="pr-button pr-invite" onClick={share}>Partager l’invitation</button>
        </> : <p>Invitations fermées.</p>}
        <Link className="pr-button" href={`/participants?barathon=${id}`}>Gérer les participants et les admissions</Link>
      </section>
    </>}
    {detail?.status === "started" && <Link href={`/app/active/${id}`} className="pr-button pr-primary">Reprendre le barathon</Link>}
    {detail && detail.status !== "started" && (detail.status !== "planned" || detail.created_by_user_id !== user.id) && <p role="alert">La planification est réservée au créateur d’un barathon planifié.</p>}
  </main>;
}
