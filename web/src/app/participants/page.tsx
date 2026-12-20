"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import Link from "next/link";
import { invitationMessage, shareInvitation } from "@/lib/barathon/invitationMessage";
import { listenForAdmissions } from "@/lib/barathon/admissionSocket";
import { request, type Summary } from "@/lib/barathon/member";
import type { BarathonDetail } from "@/lib/barathon/types";

import { authenticatedSocket, WebApiError } from "@/lib/webSession";

const modes = { open_code: "Libre par code", manual_approval: "Sur approbation", closed: "Fermé" } as const;
type Mode = keyof typeof modes;
type Settings = { mode: Mode; revision: number; join_code: string | null };
type QueueEntry = { id: string; username: string };
type Snapshot = { detail: BarathonDetail; queue: QueueEntry[]; settings: Settings | null; userId: number };

const actionStyle = "pr-button";

export default function ParticipantsPage() {
  return <MemberSpace>{props => <BarathonPicker {...props} />}</MemberSpace>;
}

function BarathonPicker({ user, onSessionLost }: MemberProps) {
  const params = useSearchParams();
  const requested = params.get("barathon");
  const from = params.get("from");
  const returnHref = requested && /^[1-9]\d*$/.test(requested) && (from === "active" || from === "planned")
    ? `/app/${from}/${requested}` : from === "profile" ? "/profile" : from === "create" ? "/app/create" : "/app";
  const [list, setList] = useState<Pick<Summary, "id" | "name">[]>();
  const [choice, setChoice] = useState<string>();
  const [failed, setFailed] = useState(false);
  const target = choice ?? requested;
  const selected = target == null ? list?.[0] : list?.find(item => String(item.id) === target);

  useEffect(() => {
    let current = true;
    const upcoming = new AbortController();
    const active = new AbortController();
    Promise.all([
      request<Summary[]>("/barathons/my/upcoming", upcoming),
      request<BarathonDetail | null>("/barathons/my/active", active),
    ]).then(([planned, running]) => {
      if (!current) return;
      setFailed(false);
      setList(running ? [running, ...planned] : planned);
    }).catch(failure => {
      if (!current) return;
      if (failure instanceof WebApiError && failure.status === 401) onSessionLost();
      else setFailed(true);
    });
    return () => { current = false; upcoming.abort(); active.abort(); };
  }, [user.id, onSessionLost]);

  return <main className="pr-content max-w-3xl">
    <Link href={returnHref} className="inline-flex min-h-11 items-center text-sm font-semibold text-slate-300 hover:text-white gap-1"><span aria-hidden="true">←</span> Retour {returnHref === "/app" ? "à l’accueil" : returnHref === "/profile" ? "au profil" : returnHref === "/app/create" ? "à la création" : "au barathon"}</Link>
    <p className="pr-kicker">Mes barathons</p>
    <h1 className="pr-title mt-2 mb-7">Participants</h1>
    {failed ? <p role="alert">Impossible de charger tes barathons.</p>
      : !list ? <p role="status">Chargement…</p>
      : !list.length ? <p className="pr-card">Aucun barathon en cours ou à venir.</p>
      : <>
        <label className="block mb-5 text-sm font-semibold">Barathon
          <select value={selected?.id ?? ""} onChange={event => setChoice(event.target.value)} className="pr-field mt-2 bg-slate-900">
            {!selected && <option value="" disabled>Barathon indisponible</option>}
            {list.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {selected && <Participants key={selected.id} id={selected.id} userId={user.id} onSessionLost={onSessionLost} />}
      </>}
  </main>;
}

function Participants({ id, userId, onSessionLost }: { id: number; userId: number; onSessionLost: () => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [shareNotice, setShareNotice] = useState("");
  const [error, setError] = useState("");
  const commands = useRef<{ reload: () => void; mutate: (suffix: string, method: string, data?: object) => void } | null>(null);

  useEffect(() => {
    const scope = new AbortController();
    const prefix = `/barathons/${id}`;
    let reading: AbortController | null = null;
    let writing = false;
    let dirty = false;
    let generation = 0;
    const valid = () => !scope.signal.aborted;

    async function reload() {
      if (!valid()) return;
      if (reading || writing) { dirty = true; return; }
      dirty = false;
      const run = new AbortController();
      reading = run;
      const version = generation;
      try {
        const detail = await request<BarathonDetail>(prefix, run);
        const creator = detail.created_by_user_id === userId;
        const manager = creator || detail.participants?.some(p => p.user.id === userId && p.role === "co_host");
        const enabled = detail.invitation_mode && ["started", "planned"].includes(detail.status);
        const queue = manager && enabled ? await request<QueueEntry[]>(prefix + "/admissions", run) : [];
        const settings = creator && enabled ? await request<Settings>(prefix + "/invitation", run) : null;
        if (valid() && version === generation) setSnapshot({ detail, queue, settings, userId });
      } catch (failure) {
        if (valid() && version === generation) {
          setSnapshot(null);
          if (failure instanceof WebApiError && failure.status === 401) onSessionLost();
          setError("Impossible d’actualiser les participants.");
        }
      } finally {
        if (reading === run) reading = null;
        if (dirty && !writing) void reload();
      }
    }

    async function mutate(suffix: string, method: string, data?: object) {
      if (!valid() || writing) return;
      writing = true;
      generation++;
      setBusy(true);
      setError("");
      const write = new AbortController();
      const abort = () => write.abort();
      scope.signal.addEventListener("abort", abort, { once: true });
      try {
        await request(prefix + suffix, write, method, data, userId);
      } catch (failure) {
        if (valid()) setError(failure instanceof WebApiError ? failure.message : "Action non confirmée. Vérifie l’état.");
      } finally {
        scope.signal.removeEventListener("abort", abort);
        writing = false;
        if (valid()) {
          setBusy(false);
          void reload();
        }
      }
    }

    commands.current = { reload, mutate };
    const close = listenForAdmissions({
      target: signal => authenticatedSocket({ scope: "me" }, signal, userId),
      onSessionLost,
      onSignal: message => {
        if (!message || message.barathon_id === id) void reload();
      },
    });
    void reload();
    return () => {
      scope.abort();
      reading?.abort();
      close();
      commands.current = null;
    };
  }, [id, userId, onSessionLost]);

  const settings = snapshot?.settings;
  const detail = snapshot?.detail;
  const isCreator = detail?.created_by_user_id === snapshot?.userId;
  const canModerate = snapshot && (isCreator || detail?.participants?.some(p => p.user.id === snapshot.userId && p.role === "co_host"));
  async function share() {
    try {
      const current = await request<BarathonDetail>(`/barathons/${id}`, new AbortController());
      if (current.created_by_user_id !== userId || !current.join_code || current.invitation_mode === "closed" || !["planned", "started"].includes(current.status)) throw new Error();
      const url = new URL(`/join/${encodeURIComponent(current.join_code)}`, window.location.origin).href;
      const organizer = current.participants?.find(p => p.user.id === current.created_by_user_id)?.user.username;
      const text = invitationMessage({ title: current.name, organizer, date: current.start_datetime, url });
      if (await shareInvitation(current.name, text) === "copied") setShareNotice("Message d’invitation copié.");
    } catch { setShareNotice("Invitation indisponible. Actualise les informations."); }
  }
  return <section className="pr-card grid gap-5">
    {shareNotice && <p role="status" className="text-sm text-slate-300">{shareNotice}</p>}
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {settings && <div className="grid gap-3">
      <label>Mode d’admission
        <select className="pr-field mt-2" value={settings.mode} disabled={busy}
          onChange={event => {
            const mode = event.target.value as Mode;
            if (mode === "closed" && !window.confirm("Fermer les invitations et annuler les demandes en attente ?")) return;
            commands.current?.mutate("/invitation", "PATCH", { mode, revision: settings.revision });
          }}>
          {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {settings.join_code && settings.mode !== "closed" &&
        <div className="flex flex-wrap gap-2">
          <Link className="pr-button pr-invite" href={`/join/${encodeURIComponent(settings.join_code)}`}>Invitation · {settings.join_code}</Link>
          <button className="pr-button" type="button" disabled={busy} onClick={() => void share()}>Partager l’invitation</button>
        </div>}
      <button className={actionStyle} disabled={busy} onClick={() => {
        if (window.confirm("Régénérer le code et annuler les demandes en attente ?")) {
          commands.current?.mutate("/invitation/rotate-code", "POST", { revision: settings.revision });
        }
      }}>Régénérer le code</button>
    </div>}
    {canModerate && <div>
      <h2 className="font-bold mb-3 flex items-center gap-2" role="status" aria-live="polite">Demandes en attente <span className={`rounded-full px-2 py-0.5 text-xs ${snapshot.queue.length ? "bg-amber-500/15 text-amber-200" : "bg-slate-800 text-slate-300"}`}>({snapshot.queue.length})</span></h2>
      <ul className="grid gap-3">{snapshot.queue.map(item => <li key={item.id} className="flex flex-wrap gap-2 items-center">
        <span className="mr-auto">{item.username}</span>
        <button className={actionStyle} disabled={busy} onClick={() =>
          commands.current?.mutate(`/admissions/${item.id}/decision`, "POST", { decision: "approve" })}>Accepter</button>
        <button className={actionStyle} disabled={busy} onClick={() =>
          commands.current?.mutate(`/admissions/${item.id}/decision`, "POST", { decision: "reject" })}>Refuser</button>
      </li>)}</ul>
    </div>}
    {detail?.participants && <ul className="grid gap-3 border-t border-slate-800 pt-4">
      {detail.participants.map(member => <li key={member.user.id} className="flex flex-wrap gap-2 items-center">
        <span className="mr-auto">{member.user.username}{member.role === "co_host" ? " · Co-hôte" : ""}</span>
        {isCreator && member.user.id !== snapshot?.userId && <>
          {settings && !member.user.is_guest && <button className={actionStyle} disabled={busy} onClick={() =>
            commands.current?.mutate(`/participants/${member.user.id}/role`, "PATCH", {
              role: member.role === "co_host" ? "participant" : "co_host",
            })}>{member.role === "co_host" ? "Rétrograder" : "Nommer co-hôte"}</button>}
          <button className={actionStyle} disabled={busy} onClick={() => {
            if (window.confirm(`Retirer l’accès à ${member.user.username} ?`)) {
              commands.current?.mutate(`/participants/${member.user.id}`, "DELETE");
            }
          }}>Retirer l’accès</button>
        </>}
      </li>)}
    </ul>}
    <button className={actionStyle} disabled={busy} onClick={() => commands.current?.reload()}>Actualiser</button>
  </section>;
}
