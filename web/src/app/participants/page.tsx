"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { admissionsWsUrl, listenForAdmissions } from "@/lib/barathon/admissionSocket";
import { fetchJsonWithTimeout } from "@/lib/barathon/http";
import type { BarathonDetail } from "@/lib/barathon/types";

const API = process.env.NEXT_PUBLIC_API_URL || "https://api.pubrush.com";
const modes = { open_code: "Libre par code", manual_approval: "Sur approbation", closed: "Fermé" } as const;
type Mode = keyof typeof modes;
type Summary = { id: number; name: string };
type Settings = { mode: Mode; revision: number; join_code: string | null };
type QueueEntry = { id: string; username: string };
type Snapshot = { detail: BarathonDetail; queue: QueueEntry[]; settings: Settings | null; userId: number };

class RequestFailure extends Error {
  constructor(public status: number) {
    super(status === 409 ? "La situation a changé. Vérifie le nouvel état." : "Impossible d’effectuer cette action.");
  }
}

async function request<T>(token: string, route: string, controller: AbortController, method = "GET", data?: object) {
  const result = await fetchJsonWithTimeout<T>(API + route, {
    method, cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, ...(data ? { "Content-Type": "application/json" } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  }, controller);
  if (!result.ok) throw new RequestFailure(result.status);
  return result.data as T;
}

function readToken() {
  try { return localStorage.getItem("pubrush_token"); } catch { return null; }
}

const actionStyle = "min-h-11 rounded-lg bg-slate-800 px-3 py-2 text-sm font-medium disabled:opacity-50";

export default function ParticipantsPage() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [list, setList] = useState<Summary[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const read = () => setToken(readToken());
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, []);
  useEffect(() => {
    const scope = new AbortController();
    setList([]);
    setSelected(null);
    setError("");
    if (token) {
      // Separate controllers keep a timeout on one backend response from discarding the other.
      const active = new AbortController();
      Promise.all([
        request<Summary[]>(token, "/barathons/my/upcoming", scope),
        request<Summary | null>(token, "/barathons/my/active", active),
      ]).then(([upcoming, running]) => {
        if (scope.signal.aborted || readToken() !== token) return;
        const values = running ? [running, ...upcoming] : upcoming;
        setList(values);
        setSelected(values[0]?.id ?? null);
      }).catch(() => {
        if (!scope.signal.aborted && readToken() === token) setError("Impossible de charger tes barathons.");
      });
      return () => { scope.abort(); active.abort(); };
    }
  }, [token]);

  return <main className="min-h-screen bg-slate-950 text-slate-100 px-5 py-12">
    <div className="max-w-2xl mx-auto">
      <Link href="/profile" className="text-sm text-amber-400">Retour au profil</Link>
      <h1 className="text-2xl font-bold mt-4 mb-5">Participants</h1>
      {token === undefined && <p role="status">Chargement…</p>}
      {token === null && <Link href="/login">Se connecter</Link>}
      {error && <p role="alert">{error}</p>}
      {token && <label className="block mb-5">Barathon
        <select value={selected ?? ""} onChange={event => setSelected(Number(event.target.value) || null)}
          className="block mt-2 w-full min-h-11 rounded-lg bg-slate-800 px-3">
          {list.length === 0 && <option value="">Aucun barathon disponible</option>}
          {list.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      {token && selected && <Participants key={selected} id={selected} token={token} />}
    </div>
  </main>;
}

function Participants({ id, token }: { id: number; token: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const commands = useRef<{ reload: () => void; mutate: (suffix: string, method: string, data?: object) => void } | null>(null);

  useEffect(() => {
    const scope = new AbortController();
    const prefix = `/barathons/${id}`;
    let reading: AbortController | null = null;
    let writing = false;
    let dirty = false;
    let generation = 0;
    let userId: number | null = null;
    const valid = () => !scope.signal.aborted && readToken() === token;

    async function reload() {
      if (!valid()) return;
      if (reading || writing) { dirty = true; return; }
      dirty = false;
      const run = new AbortController();
      reading = run;
      const version = generation;
      try {
        userId ??= (await request<{ id: number }>(token, "/me", run)).id;
        const detail = await request<BarathonDetail>(token, prefix, run);
        const creator = detail.created_by_user_id === userId;
        const manager = creator || detail.participants?.some(p => p.user.id === userId && p.role === "co_host");
        const enabled = detail.invitation_mode && ["started", "planned"].includes(detail.status);
        const queue = manager && enabled ? await request<QueueEntry[]>(token, prefix + "/admissions", run) : [];
        const settings = creator && enabled ? await request<Settings>(token, prefix + "/invitation", run) : null;
        if (valid() && version === generation) setSnapshot({ detail, queue, settings, userId });
      } catch (failure) {
        if (valid() && version === generation) {
          if (failure instanceof RequestFailure && [401, 403, 404].includes(failure.status)) setSnapshot(null);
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
        await request(token, prefix + suffix, write, method, data);
      } catch (failure) {
        if (valid()) setError(failure instanceof RequestFailure ? failure.message : "Action non confirmée. Vérifie l’état.");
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
      url: async () => valid() ? admissionsWsUrl(API, "/ws/me", "token", token) : null,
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
  }, [id, token]);

  const settings = snapshot?.settings;
  const detail = snapshot?.detail;
  const isCreator = detail?.created_by_user_id === snapshot?.userId;
  const canModerate = snapshot && (isCreator || detail?.participants?.some(p => p.user.id === snapshot.userId && p.role === "co_host"));
  return <section className="grid gap-5 rounded-2xl bg-slate-900 p-5">
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {settings && <div className="grid gap-3">
      <label>Mode d’admission
        <select className="block min-h-11 rounded-lg bg-slate-800 px-3 mt-2" value={settings.mode} disabled={busy}
          onChange={event => {
            const mode = event.target.value as Mode;
            if (mode === "closed" && !window.confirm("Fermer les invitations et annuler les demandes en attente ?")) return;
            commands.current?.mutate("/invitation", "PATCH", { mode, revision: settings.revision });
          }}>
          {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {settings.join_code && settings.mode !== "closed" &&
        <Link className="text-amber-400" href={`/join/${encodeURIComponent(settings.join_code)}`}>Invitation · {settings.join_code}</Link>}
      <button className={actionStyle} disabled={busy} onClick={() => {
        if (window.confirm("Régénérer le code et annuler les demandes en attente ?")) {
          commands.current?.mutate("/invitation/rotate-code", "POST", { revision: settings.revision });
        }
      }}>Régénérer le code</button>
    </div>}
    {canModerate && <div>
      <h2 className="font-bold mb-3">Demandes en attente ({snapshot.queue.length})</h2>
      <ul className="grid gap-3">{snapshot.queue.map(item => <li key={item.id} className="flex flex-wrap gap-2 items-center">
        <span className="mr-auto">{item.username}</span>
        <button className={actionStyle} disabled={busy} onClick={() =>
          commands.current?.mutate(`/admissions/${item.id}/decision`, "POST", { decision: "approve" })}>Accepter</button>
        <button className={actionStyle} disabled={busy} onClick={() =>
          commands.current?.mutate(`/admissions/${item.id}/decision`, "POST", { decision: "reject" })}>Refuser</button>
      </li>)}</ul>
    </div>}
    {detail?.participants && <ul className="grid gap-3">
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
