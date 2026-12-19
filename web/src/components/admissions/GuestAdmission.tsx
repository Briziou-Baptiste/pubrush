"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatFrDateTime } from "@/lib/dateTime";
import { PublicForm } from "@/components/Brand";
import Link from "next/link";
import { listenForAdmissions } from "@/lib/barathon/admissionSocket";
import { fetchJsonWithTimeout } from "@/lib/barathon/http";
import { readWebSession, socketUrl, WEB_API, type WebSession } from "@/lib/webSession";
import type { BarathonDetail, BarathonPreviewByCode, GuestSession } from "@/lib/barathon/types";

const endpoint = "/join/api/admission";

export type ConfirmedGuest = { session: GuestSession; preview: BarathonPreviewByCode; stops: BarathonDetail["stops"] };
type State = { id?: string; status: "pending" | "approved" | "rejected" | "cancelled"; barathon_id?: number };
type Mode = "open_code" | "manual_approval";

export function guestAdmission<T>(code: string, action: string, controller: AbortController, details = {}) {
  return fetchJsonWithTimeout<T>(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, action, ...details }),
    cache: "no-store",
  }, controller, 8000, { parseErrorBody: true });
}

async function confirmGuest(issued: WebSession, id: number, controller: AbortController): Promise<ConfirmedGuest | null> {
  const identity = await readWebSession(controller);
  if (!identity?.user.is_guest || identity.user.id !== issued.user.id) return null;
  const detail = await fetchJsonWithTimeout<BarathonDetail>(`${WEB_API}/barathons/${id}`, {
    cache: "no-store", credentials: "same-origin",
  }, controller);
  if ([401, 403, 404].includes(detail.status)) return null;
  if (!detail.ok || detail.data?.id !== id) throw new Error("Impossible de confirmer l’accès. Réessaie.");
  const b = detail.data;
  return {
    session: { barathon_id: id, barathon_name: b.name, username: identity.user.username, user_id: identity.user.id },
    preview: {
      id, name: b.name, status: b.status, join_code: "", start_datetime: b.start_datetime,
      creator_username: "", stops_count: b.stops?.length ?? 0, participants_count: b.participants?.length ?? 0,
    },
    stops: b.stops ?? [],
  };
}

export default function GuestAdmission({
  code,
  onConfirmed,
  allowMemberReplace = false,
  onMemberSession,
}: {
  code: string;
  onConfirmed: (value: ConfirmedGuest) => void;
  allowMemberReplace?: boolean;
  onMemberSession?: (id: number) => void;
}) {
  const [previewInfo, setPreviewInfo] = useState<{ name?: string; start_datetime?: string; creator_username?: string }>();
  const [mode, setMode] = useState<Mode | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const scope = useRef<AbortController | null>(null);
  const active = useRef<AbortController | null>(null);
  const dirty = useRef(false);
  const requestId = useRef<string | undefined>(undefined);

  const hasUnconfirmedMemberSession = useCallback(async (controller: AbortController) => {
    if (allowMemberReplace || !onMemberSession) return false;
    const session = await readWebSession(controller);
    if (session && !session.user.is_guest) {
      onMemberSession(session.user.id);
      return true;
    }
    return false;
  }, [allowMemberReplace, onMemberSession]);

  const run = useCallback(async (action: "status" | "prepare" | "cancel" | "forget", name?: string) => {
    if (active.current) {
      if (action === "status") dirty.current = true;
      return;
    }
    const lifetime = scope.current;
    if (!lifetime || lifetime.signal.aborted) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    lifetime.signal.addEventListener("abort", abort, { once: true });
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      do {
        dirty.current = false;
        if (action === "prepare" && await hasUnconfirmedMemberSession(controller)) return;
        if (action === "prepare" || action === "forget") {
          const changed = await guestAdmission(code, action, controller, { username: name });
          if (!changed.ok) throw new Error("Impossible de préparer la demande. Réessaie.");
          if (action === "forget") {
            requestId.current = undefined;
            setState(null);
          }
        }
        const result = await guestAdmission<State & { attempt?: false; reason?: string }>(
          code, action === "cancel" ? "cancel" : "status", controller, { id: requestId.current },
        );
        if (controller.signal.aborted || lifetime.signal.aborted) return;
        if (action === "cancel" && result.status === 409) {
          dirty.current = true;
          break;
        }
        if (result.data?.attempt === false) {
          if (action === "prepare") throw new Error("Autorise les cookies de session pour rejoindre le barathon.");
          const lookup = await fetchJsonWithTimeout<{ mode?: Mode; name?: string; start_datetime?: string; creator_username?: string }>(`${WEB_API}/barathons/invitations/lookup`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ join_code: code }),
          }, controller);
          if (lifetime.signal.aborted) return;
          if (!lookup.ok) {
            setMode(null);
            throw new Error(lookup.status === 404 ? "Cette invitation n’est plus disponible." : "Impossible de vérifier l’invitation.");
          }
          setMode(lookup.data?.mode ?? null);
          setPreviewInfo(lookup.data ?? undefined);
        } else if (result.ok && result.data?.status) {
          const current = result.data;
          requestId.current = current.id;
          setState(current);
          if (current.status === "approved" && current.id && current.barathon_id) {
            if (await hasUnconfirmedMemberSession(controller)) return;
            const session = await guestAdmission<WebSession>(code, "web-session", controller, { id: current.id });
            if (lifetime.signal.aborted) return;
            if (session.status === 409 || session.status === 404) {
              setState({ id: current.id, status: "cancelled" });
              return;
            }
            if (!session.ok || !session.data?.user) throw new Error("Impossible de rétablir la session. Réessaie.");
            const confirmed = await confirmGuest(session.data, current.barathon_id, controller);
            if (lifetime.signal.aborted) return;
            if (confirmed) onConfirmed(confirmed);
            else setState({ id: current.id, status: "cancelled" });
            return;
          }
        } else if (result.status === 404) {
          setState({ status: "cancelled" });
        } else {
          throw new Error(result.status === 429 ? "Trop de demandes pour le moment. Réessaie plus tard." : "Impossible de vérifier la demande. Réessaie.");
        }
      } while (action === "status" && dirty.current && !lifetime.signal.aborted);
    } catch (failure) {
      if (!lifetime.signal.aborted) setError(!controller.signal.aborted && failure instanceof Error
        ? failure.message : "Le serveur tarde à répondre. Réessaie.");
    } finally {
      lifetime.signal.removeEventListener("abort", abort);
      if (active.current === controller) {
        active.current = null;
        if (!lifetime.signal.aborted) {
          setBusy(false);
          if (dirty.current && action !== "status") void run("status");
        }
      }
    }
  }, [code, onConfirmed, hasUnconfirmedMemberSession]);

  useEffect(() => {
    const lifetime = new AbortController();
    scope.current = lifetime;
    void run("status");
    return () => {
      lifetime.abort();
      active.current = null;
    };
  }, [run]);

  const pendingId = state?.status === "pending" ? state.id : undefined;
  useEffect(() => {
    if (!pendingId) return;
    return listenForAdmissions({
      target: async (signal) => {
        if (signal.aborted) return null;
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal.addEventListener("abort", abort, { once: true });
        try {
          const result = await guestAdmission<{ ticket: string }>(code, "ws-ticket", controller, { id: pendingId });
          if (!result.ok || !result.data?.ticket) return null;
          const url = socketUrl(`/ws/admissions/${pendingId}`);
          url.searchParams.set("ticket", result.data.ticket);
          return { url: url.href };
        } finally {
          signal.removeEventListener("abort", abort);
        }
      },
      onSignal: (message) => {
        if (!message || message.type === "ADMISSION_STATUS_CHANGED") void run("status");
      },
    });
  }, [code, pendingId, run]);

  return (
    <PublicForm>
        <p className="pr-kicker mb-2">Accès invité</p>
        <h1 className="text-xl font-bold mb-4">{pendingId ? "Demande en attente" : "Rejoindre un barathon"}</h1>
        {pendingId && <p role="status">L’organisateur ou un co-hôte doit confirmer ton accès.</p>}
        {state?.status === "rejected" && <p role="status">Ta demande a été refusée.</p>}
        {state?.status === "cancelled" && <p role="status">Cette demande est annulée, expirée ou son accès a été retiré.</p>}
        {state?.status === "approved" && <p role="status">Accès accepté. Ouverture du barathon…</p>}
        {error && <p role="alert" className="mt-4 text-rose-300">{error}</p>}
        {previewInfo?.name && !state && <p className="text-sm text-slate-300 mb-3">{previewInfo.name}{previewInfo.creator_username ? ` · Invitation de ${previewInfo.creator_username}` : ""}{previewInfo.start_datetime ? ` · ${formatFrDateTime(previewInfo.start_datetime)}` : ""}</p>}
        {mode && !state && (
          <form className="mt-4 grid gap-3" onSubmit={(event) => {
            event.preventDefault();
            if (username.trim().length >= 2) void run("prepare", username.trim());
          }}>
            <label htmlFor="username">Ton prénom ou pseudo</label>
            <input id="username" required minLength={2} maxLength={30} value={username}
              onChange={(event) => setUsername(event.target.value)} className="pr-field" />
            <button type="submit" className="pr-button pr-continue" disabled={busy}>
              {mode === "manual_approval" ? "Demander à rejoindre" : "Rejoindre le barathon"}
            </button>
          </form>
        )}
        <div className="mt-5 flex flex-wrap gap-4 text-sm">
          {pendingId && <button className="pr-button" disabled={busy} onClick={() => void run("cancel")}>Annuler ma demande</button>}
          {(pendingId || error) && <button className="pr-button" disabled={busy} onClick={() => void run("status")}>Actualiser</button>}
          {(state?.status === "cancelled" || state?.status === "rejected") &&
            <button className="pr-button" disabled={busy} onClick={() => void run("forget")}>Saisir une nouvelle demande</button>}
          <Link href="/join" className="inline-flex min-h-11 items-center text-amber-300">Saisir un autre code</Link>
          <a href={`pubrush://join/${encodeURIComponent(code)}`} className="inline-flex min-h-11 items-center text-amber-300">Ouvrir l’app</a>
        </div>
    </PublicForm>
  );
}
