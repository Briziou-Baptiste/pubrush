"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import VenueSearch, { type Venue } from "@/components/planning/VenueSearch";
import { request } from "@/lib/barathon/member";
import type { BarathonDetail, BarathonStop } from "@/lib/barathon/types";
import { sessionHeaders, WebApiError } from "@/lib/webSession";

export function memberCapabilities(detail: BarathonDetail | undefined, userId: number, role?: string | null) {
  const creator = detail?.created_by_user_id === userId;
  const coHost = detail?.participants?.some(p => p.user.id === userId && p.role === "co_host") ?? false;
  const routeManager = creator || (!!detail && /^(ma[iî]tre du trajet|capitaine)$/i.test(role ?? ""));
  return { creator, coHost, routeManager, canEnd: detail?.can_end === true, pilot: routeManager || coHost };
}

export default function ActiveCommands({ detail, currentStop, userId, role, connected, refresh, onSessionLost }: {
  detail: BarathonDetail; currentStop: BarathonStop | null; userId: number; role?: string | null;
  connected: boolean; refresh: () => Promise<unknown>; onSessionLost: () => void;
}) {
  const { routeManager, pilot, canEnd } = memberCapabilities(detail, userId, role);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [target, setTarget] = useState<number | "add" | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);
  const disabled = busy || !connected;
  const id = detail.id;
  async function mutate(route: string, data?: object) {
    if (pending.current || !connected || ((route === "stop" || route === "finish") && !canEnd)) return;
    const controller = new AbortController();
    pending.current = controller; setBusy(true); setNotice("");
    try {
      await request(`/barathons/${id}/${route}`, controller, "POST", data, userId);
    } catch (error) {
      if (pending.current !== controller) return;
      if (error instanceof WebApiError && error.status === 401) onSessionLost();
      else setNotice("Action non confirmée. Vérifie l’état actualisé avant de réessayer.");
    } finally {
      if (pending.current === controller) {
        try { await refresh(); } finally {
          if (pending.current === controller) { pending.current = null; setBusy(false); setTarget(null); }
        }
      }
    }
  }
  function selectVenue(venue: Venue) {
    if (target === null || !routeManager) return;
    const { name, latitude, longitude, stop_type } = venue;
    void mutate(target === "add" ? "stops/add" : `stops/${target}/replace`, {
      name, latitude, longitude, stop_type,
      ...(target === "add" ? { position: "at_end" } : { reason: "Modification du parcours actif" }),
    });
  }
  async function share() {
    try {
      const controller = new AbortController();
      await sessionHeaders(controller, userId);
      const fresh = await request<BarathonDetail>(`/barathons/${id}`, controller);
      await sessionHeaders(controller, userId);
      if (fresh.status !== "started" || fresh.invitation_mode === "closed" || !fresh.join_code) throw new Error();
      const url = new URL(`/join/${encodeURIComponent(fresh.join_code)}`, window.location.origin).href;
      if (navigator.share) await navigator.share({ title: fresh.name, url });
      else { await navigator.clipboard.writeText(url); setNotice("Lien d’invitation copié."); }
    } catch { setNotice("Invitation indisponible ou partage annulé."); }
  }
  return <section className="pr-card grid gap-3" aria-label="Pilotage du barathon">
    <h2 className="text-xl font-bold">Pilotage du barathon</h2>
    {!connected && <p className="text-sm text-slate-400">Commandes suspendues pendant la synchronisation.</p>}
    <div className="flex flex-wrap gap-2">
      <Link href={`/participants?barathon=${id}`} className="pr-button">Participants et admissions</Link>
      {detail.invitation_mode !== "closed" && detail.join_code && <button className="pr-button pr-invite" disabled={disabled} onClick={() => void share()}>Partager l’invitation</button>}
      {pilot && currentStop && <button className="pr-button pr-primary" disabled={disabled} onClick={() => void mutate(`next-step?expected_stop_id=${currentStop.id}`)}>Valider l’étape</button>}
      {routeManager && currentStop && <button className="pr-button" disabled={disabled} onClick={() => setTarget(currentStop.id)}>Remplacer l’étape</button>}
      {routeManager && <button className="pr-button" disabled={disabled} onClick={() => setTarget("add")}>Ajouter une étape</button>}
    </div>
    {target !== null && routeManager && <><button className="pr-button" disabled={busy} onClick={() => setTarget(null)}>Annuler</button><VenueSearch onSelect={selectVenue} disabled={disabled} onSessionLost={onSessionLost} action={target === "add" ? "Ajouter" : "Choisir"} /></>}
    <div className="flex flex-wrap gap-2 border-t border-slate-800 pt-3">
      {canEnd && !currentStop && <button className="pr-button pr-primary" disabled={disabled} onClick={() => { if (window.confirm("Clôturer ce barathon ?")) void mutate("finish"); }}>Clôturer le barathon</button>}
      {canEnd && <button className="pr-button text-rose-300" disabled={disabled} onClick={() => { if (window.confirm("Arrêter ce barathon ?")) void mutate("stop"); }}>Arrêter le barathon</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
  </section>;
}
