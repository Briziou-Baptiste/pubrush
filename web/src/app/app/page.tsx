"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CalendarDays, ChevronRight, History, KeyRound, MapPin, Radio, Route, Users } from "lucide-react";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import { request, type Summary } from "@/lib/barathon/member";
import { findCurrentStop, type BarathonDetail } from "@/lib/barathon/types";
import { WebApiError } from "@/lib/webSession";

type Lists = { active: BarathonDetail | null; upcoming: Summary[]; past: Summary[] };
const errors = {
  active: "Impossible de charger le barathon en cours.",
  upcoming: "Impossible de charger les prochains barathons.",
  past: "Historique indisponible.",
};

// Each section has its own deadline. A missing history route must not hide current events.
function useList<K extends keyof Lists>(kind: K, { user, onSessionLost }: MemberProps) {
  const [data, setData] = useState<Lists[K]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    request<Lists[K]>(`/barathons/my/${kind}`, controller).then(value => {
      if (!current) return;
      if (kind !== "active" && !Array.isArray(value)) throw new Error();
      setData(value);
      setFailed(false);
    }).catch(error => {
      if (!current) return;
      setData(undefined);
      if (error instanceof WebApiError && error.status === 401) onSessionLost();
      else setFailed(true);
    });
    return () => { current = false; controller.abort(); };
  }, [kind, user, onSessionLost, retry]);

  const notice = failed ? (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm text-rose-300">
      {errors[kind]}
      <button className="pr-button" onClick={() => { setFailed(false); setRetry(value => value + 1); }}>Réessayer</button>
    </div>
  ) : data === undefined ? <p role="status">Chargement…</p> : null;
  return { data, notice };
}

function dateLabel(value: Summary["start_datetime"]) {
  if (!value) return "Date à confirmer";
  // As in the mobile client, naive API timestamps are UTC.
  const date = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : value + "Z");
  return Number.isNaN(date.valueOf()) ? "Date à confirmer" : date.toLocaleString("fr-FR", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function participants(id: number) {
  return `/participants?barathon=${id}`;
}

function Active(props: MemberProps) {
  const { data: item, notice } = useList("active", props);
  const stop = item && findCurrentStop(item.stops);
  return (
    <section className={`pr-card ${item ? "border-rose-500/30 bg-linear-to-r from-rose-500/10 to-violet-500/10" : ""}`}>
      <h2 className="flex gap-2 items-center font-bold"><Radio size={20} className="text-rose-400" /> En cours</h2>
      <div className="mt-4">
        {notice ?? (item ? (
          <div className="flex flex-wrap items-center justify-between gap-5">
            <div>
              <h3 className="text-2xl font-black tracking-tight">{item.name}</h3>
              <p className="mt-2 flex items-center gap-2 text-sm text-slate-300">
                <MapPin size={16} className="shrink-0" />
                {stop ? `Étape en cours · ${stop.name}` : dateLabel(item.start_datetime)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2"><Link href={`/app/active/${item.id}`} className="pr-button pr-primary"><Radio size={17} /> Reprendre le barathon</Link><Link href={participants(item.id)} className="pr-button"><Users size={17} /> Voir les participants</Link></div>
          </div>
        ) : <p className="text-slate-400">Aucun barathon en cours.</p>)}
      </div>
    </section>
  );
}

function Events({ kind, ...props }: MemberProps & { kind: "upcoming" | "past" }) {
  const { data, notice } = useList(kind, props);
  const past = kind === "past";
  const Icon = past ? History : CalendarDays;
  return (
    <section className="pr-card">
      <h2 className="flex gap-2 items-center text-lg font-bold mb-4">
        <Icon size={20} className={past ? "text-violet-400" : "text-rose-400"} />
        {past ? "Passés" : "À venir"}
      </h2>
      {notice ?? (!data?.length ? <p className="text-slate-400">{past ? "Aucun barathon passé." : "Aucun barathon prévu."}</p> :
        <ul className="divide-y divide-slate-800">
          {data.map(item => (
            <li key={item.id} className="py-4 first:pt-0 last:pb-0">
              <p className="text-sm text-slate-400">{dateLabel(item.start_datetime)}</p>
              <h3 className="my-1 text-lg font-bold">{item.name}</h3>
              <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-300">
                <span className="inline-flex items-center gap-1.5"><Route size={15} />{item.stops.length} étape{item.stops.length > 1 && "s"}</span>
                <span className="inline-flex items-center gap-1.5"><Users size={15} />{item.participants_count} participant{item.participants_count > 1 && "s"}</span>
              </p>
              {past ? <span className="inline-block mt-3 rounded-lg bg-slate-800 px-2 py-1 text-xs font-semibold text-slate-300">
                {item.status === "completed" ? "Terminé" : item.status === "stopped" ? "Arrêté" : item.status === "failed" ? "Échoué" : "Passé"}
              </span> :
                <Link href={participants(item.id)} className="inline-flex min-h-11 items-center gap-1 text-sm font-bold text-rose-400 hover:underline">
                  Voir les participants <ChevronRight size={16} />
                </Link>}
              {!past && item.created_by_user_id === props.user.id && <Link href={`/app/planned/${item.id}`} className="pr-button ml-2">Gérer le barathon</Link>}
            </li>
          ))}
        </ul>)}
    </section>
  );
}

export default function Dashboard() {
  return <MemberSpace>{props => (
    <main className="pr-content grid content-start gap-5">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-2">
        <div>
          <p className="pr-kicker">Salut, {props.user.username}</p>
          <h1 className="pr-title mt-2">Mes barathons</h1>
        </div>
        <div className="flex flex-wrap gap-2"><Link href="/app/create" className="pr-button pr-primary">Créer un barathon</Link><Link href="/join" className="pr-button pr-invite"><KeyRound size={17} /> Rejoindre en invité</Link></div>
      </div>
      <Active {...props} />
      <div className="grid items-start gap-5 md:grid-cols-2">
        <Events kind="upcoming" {...props} />
        <Events kind="past" {...props} />
      </div>

    </main>
  )}</MemberSpace>;
}
