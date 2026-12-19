"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PublicForm } from "@/components/Brand";
import { fetchJsonWithTimeout } from "@/lib/barathon/http";
import { request } from "@/lib/barathon/member";
import { listenForAdmissions } from "@/lib/barathon/admissionSocket";
import { authenticatedSocket, sessionHeaders, WEB_API } from "@/lib/webSession";
import { formatFrDateTime } from "@/lib/dateTime";
import type { BarathonDetail } from "@/lib/barathon/types";

type Preview = { mode: "open_code" | "manual_approval"; name?: string; start_datetime?: string; creator_username?: string };
type State = { id?: string; attempt?: boolean; status: "pending" | "approved" | "rejected" | "cancelled"; barathon_id?: number };

export default function MemberAdmission({ code, userId, onGuest }: { code: string; userId: number; onGuest: () => void }) {
  const router = useRouter();
  const [preview, setPreview] = useState<Preview>();
  const [state, setState] = useState<State>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const scope = useRef<AbortController | null>(null);
  const running = useRef(false);
  const dirty = useRef(false);
  const id = state?.id;
  useEffect(() => {
    const lifetime = new AbortController();
    const controller = new AbortController();
    scope.current = lifetime;
    void fetchJsonWithTimeout<Preview>(WEB_API + "/barathons/invitations/lookup", {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ join_code: code }),
    }, controller).then(result => {
      if (!lifetime.signal.aborted) {
        if (result.ok && result.data) setPreview(result.data);
        else setError("Cette invitation n’est plus disponible.");
      }
    }).catch(() => { if (!lifetime.signal.aborted) setError("Impossible de vérifier l’invitation."); });
    return () => { lifetime.abort(); controller.abort(); scope.current = null; };
  }, [code]);

  const run = useCallback(async (action: "member-submit" | "member-status" | "member-cancel") => {
    const lifetime = scope.current;
    if (!lifetime || lifetime.signal.aborted) return;
    if (running.current) { if (action === "member-status") dirty.current = true; return; }
    running.current = true;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    const abort = () => controller.abort();
    lifetime.signal.addEventListener("abort", abort, { once: true });
    try {
      do {
        dirty.current = false;
        const csrf = await sessionHeaders(controller, userId);
        const result = await fetchJsonWithTimeout<State>("/join/api/admission", {
          method: "POST", cache: "no-store", headers: { ...csrf, "Content-Type": "application/json" },
          body: JSON.stringify({ code, action, id }),
        }, controller);
        if (!result.ok || !result.data) throw new Error();
        if (controller.signal.aborted || result.data.attempt === false) return;
        setState(result.data);
        if (result.data.status === "approved" && result.data.barathon_id) {
          const detail = await request<BarathonDetail>(`/barathons/${result.data.barathon_id}`, controller);
          if (!controller.signal.aborted) router.replace(detail.status === "started" ? `/app/active/${detail.id}` : `/app/planned/${detail.id}`);
          return;
        }
      } while (action === "member-status" && dirty.current && !controller.signal.aborted);
    } catch { if (!lifetime.signal.aborted) setError("Impossible de confirmer la demande. Réessaie."); }
    finally {
      lifetime.signal.removeEventListener("abort", abort);
      running.current = false;
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }, [code, id, router, userId]);

  // The HTTP-only cookie remembers an owned pending request; no token in browser storage.
  const resumed = useRef(false);
  useEffect(() => {
    if (!preview || resumed.current) return;
    resumed.current = true;
    void run("member-status");
  }, [preview, run]);

  useEffect(() => {
    if (!id || state?.status !== "pending") return;
    return listenForAdmissions({
      target: signal => authenticatedSocket({ scope: "me" }, signal, userId),
      onSessionLost: () => router.replace("/login"),
      onSignal: message => { if (!message || message.type === "ADMISSION_STATUS_CHANGED") void run("member-status"); },
    });
  }, [id, state?.status, userId, router, run]);

  return <PublicForm member>
    <h1 className="text-2xl font-black">{preview?.name || "Rejoindre un barathon"}</h1>
    {preview?.creator_username && <p className="mt-2 text-sm text-slate-300">Invitation de {preview.creator_username}</p>}
    {preview?.start_datetime && <p className="text-sm text-slate-300">{formatFrDateTime(preview.start_datetime)}</p>}
    {preview?.mode === "manual_approval" && <p className="mt-3 text-sm text-slate-300">Sur approbation : les informations du barathon seront disponibles après admission.</p>}
    {state?.status === "pending" && <p role="status" className="mt-3 text-amber-200">Demande en attente de confirmation.</p>}
    {state?.status === "rejected" && <p role="status" className="mt-3">Demande refusée.</p>}
    {state?.status === "cancelled" && <p role="status" className="mt-3">Demande annulée ou expirée.</p>}
    {error && <p role="alert" className="mt-3 text-rose-300">{error}</p>}
    <div className="mt-5 grid gap-2">
      {preview && (!state || state.status === "rejected" || state.status === "cancelled") &&
        <button className="pr-button pr-primary" disabled={busy} onClick={() => void run("member-submit")}>{preview.mode === "manual_approval" ? "Demander à rejoindre" : "Rejoindre avec mon compte"}</button>}
      {state?.status === "pending" && <>
        <button className="pr-button" disabled={busy} onClick={() => void run("member-status")}>Actualiser</button>
        <button className="pr-button" disabled={busy} onClick={() => void run("member-cancel")}>Annuler ma demande</button>
      </>}
      <Link href="/app" className="pr-button">Retour à mon espace</Link>
      {!state && <button className="pr-button pr-invite" disabled={busy} onClick={onGuest}>Continuer en invité (quitter ma session)</button>}
    </div>
  </PublicForm>;
}
