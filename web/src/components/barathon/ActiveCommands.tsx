"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { invitationMessage, shareInvitation } from "@/lib/barathon/invitationMessage";
import { CheckCircle2, Flag, KeyRound, Plus, RefreshCw, Square, Users } from "lucide-react";
import VenueSearch, { type Venue } from "@/components/planning/VenueSearch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  const [confirmEnd, setConfirmEnd] = useState<"finish" | "stop" | null>(null);
  const endTriggerRef = useRef<HTMLButtonElement | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);
  const disabled = busy || !connected;
  const id = detail.id;

  async function mutate(route: string, data?: object) {
    if (pending.current || !connected || ((route === "stop" || route === "finish") && !canEnd)) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice("");
    try {
      await request(`/barathons/${id}/${route}`, controller, "POST", data, userId);
    } catch (error) {
      if (pending.current !== controller) return;
      if (error instanceof WebApiError && error.status === 401) onSessionLost();
      else setNotice("Action non confirmée. Vérifie l’état actualisé avant de réessayer.");
    } finally {
      if (pending.current === controller) {
        try {
          await refresh();
        } finally {
          if (pending.current === controller) {
            pending.current = null;
            setBusy(false);
            setTarget(null);
          }
        }
      }
    }
  }

  function selectVenue(venue: Venue) {
    if (target === null || !routeManager) return;
    const { name, latitude, longitude, stop_type } = venue;
    void mutate(target === "add" ? "stops/add" : `stops/${target}/replace`, {
      name,
      latitude,
      longitude,
      stop_type,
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
      const organizer = fresh.participants?.find(p => p.user.id === fresh.created_by_user_id)?.user.username;
      const text = invitationMessage({ title: fresh.name, organizer, date: fresh.start_datetime, url });
      if (await shareInvitation(fresh.name, text) === "copied") setNotice("Message d’invitation copié.");
    } catch {
      setNotice("Invitation indisponible ou partage annulé.");
    }
  }

  return (
    <section className="pr-card grid gap-3" aria-label="Pilotage du barathon">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-white">Pilotage du barathon</h2>
        <Badge variant={connected ? "success" : "invite"}>
          {connected ? "Synchronisé" : "Reconnexion…"}
        </Badge>
      </div>
      {!connected && (
        <p className="text-xs text-slate-400">Commandes suspendues pendant la synchronisation.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {pilot && currentStop && (
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={disabled}
            onClick={() => void mutate(`next-step?expected_stop_id=${currentStop.id}`)}
          >
            <CheckCircle2 size={14} aria-hidden /> Valider l’étape
          </Button>
        )}
        <Button asChild size="sm">
          <Link href={`/participants?barathon=${id}&from=active`}>
            <Users size={14} aria-hidden /> Participants et admissions
          </Link>
        </Button>
        {detail.invitation_mode !== "closed" && detail.join_code && (
          <Button type="button" size="sm" variant="invite" disabled={disabled} onClick={() => void share()}>
            <KeyRound size={14} aria-hidden /> Partager l’invitation
          </Button>
        )}
        {routeManager && currentStop && (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setTarget(currentStop.id)}>
            <RefreshCw size={13} aria-hidden /> Remplacer l’étape
          </Button>
        )}
        {routeManager && (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setTarget("add")}>
            <Plus size={14} aria-hidden /> Ajouter une étape
          </Button>
        )}
      </div>

      {target !== null && routeManager && (
        <div className="grid gap-2 border-t border-slate-800 pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-300">
              {target === "add" ? "Ajouter une étape" : "Remplacer l’étape en cours"}
            </span>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setTarget(null)}>
              Annuler
            </Button>
          </div>
          <VenueSearch
            onSelect={selectVenue}
            disabled={disabled}
            onSessionLost={onSessionLost}
            action={target === "add" ? "Ajouter" : "Choisir"}
          />
        </div>
      )}

      {canEnd && (
        <div className="flex flex-wrap gap-2 border-t border-slate-800/80 pt-3">
          {!currentStop && (
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={disabled}
              onClick={event => {
                endTriggerRef.current = event.currentTarget;
                setConfirmEnd("finish");
              }}
            >
              <Flag size={14} aria-hidden /> Clôturer le barathon
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={disabled}
            onClick={event => {
              endTriggerRef.current = event.currentTarget;
              setConfirmEnd("stop");
            }}
          >
            <Square size={12} aria-hidden /> Arrêter le barathon
          </Button>
        </div>
      )}

      {notice && <p role="status" className="text-xs text-amber-200">{notice}</p>}

      <Dialog open={confirmEnd !== null} onOpenChange={open => { if (!open) setConfirmEnd(null); }}>
        <DialogContent
          onCloseAutoFocus={event => {
            const target = endTriggerRef.current;
            if (target && target.isConnected) {
              event.preventDefault();
              target.focus();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {confirmEnd === "finish" ? "Clôturer ce barathon ?" : "Arrêter ce barathon ?"}
            </DialogTitle>
            <DialogDescription>
              {confirmEnd === "finish"
                ? "Le barathon sera marqué comme terminé pour tous les participants."
                : "Cette action interrompt définitivement la session en cours pour tout le groupe."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setConfirmEnd(null)}>
              Annuler
            </Button>
            <Button
              type="button"
              variant={confirmEnd === "finish" ? "primary" : "destructive"}
              disabled={disabled}
              onClick={() => {
                const action = confirmEnd;
                setConfirmEnd(null);
                if (action) void mutate(action);
              }}
            >
              Confirmer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
