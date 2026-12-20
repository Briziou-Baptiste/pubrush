"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CalendarDays, CheckCircle2, Clock, MapPin, Users } from "lucide-react";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import ExpensePanel from "@/components/barathon/ExpensePanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/barathon/member";
import { sortStops, type BarathonDetail } from "@/lib/barathon/types";
import { formatFrDateTime, parseApiDate } from "@/lib/dateTime";
import { WebApiError } from "@/lib/webSession";

function duration(start?: string | null, end?: string | null) {
  const first = parseApiDate(start);
  const last = parseApiDate(end);
  if (!first || !last) return "Indisponible";
  const minutes = Math.floor((last.getTime() - first.getTime()) / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return "Indisponible";
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

function Recap({ id, ...props }: MemberProps & { id: string }) {
  const [detail, setDetail] = useState<BarathonDetail>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!/^[1-9]\d*$/.test(id)) { setError(true); return; }
    let live = true;
    const controller = new AbortController();
    request<BarathonDetail>(`/barathons/${id}`, controller).then(value => {
      if (live) { setDetail(value); setError(false); }
    }).catch(err => {
      if (!live) return;
      if (err instanceof WebApiError && err.status === 401) props.onSessionLost();
      else setError(true);
    });
    return () => { live = false; controller.abort(); };
  }, [id, props.onSessionLost, retry]);
  const stops = detail ? sortStops(detail.stops) : [];
  const completed = stops.filter(stop => stop.is_completed);
  const status = detail?.status;
  const statusLabel = status === "completed" ? "Terminé" : status === "stopped" ? "Arrêté" : status === "failed" ? "Échoué" : status === "started" ? "En cours" : "Prévu";
  return <main className="pr-content grid content-start gap-4">
    <Link href="/app" className="text-sm font-bold text-rose-300">← Mes barathons</Link>
    {!detail ? <div className="pr-card grid gap-3">{error ? <><p role="alert">Barathon inaccessible.</p><Button onClick={() => {setError(false); setRetry(v => v + 1);}}>Réessayer</Button></> : <p role="status">Chargement du barathon…</p>}</div> : <>
      <header className="pr-card grid gap-4">
        <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><h1 className="pr-title break-words">{detail.name}</h1><p className="mt-2 flex items-center gap-2 text-sm text-slate-400"><CalendarDays size={16} aria-hidden />{formatFrDateTime(detail.started_at ?? detail.start_datetime)}</p></div><Badge variant={status === "completed" ? "success" : "muted"}>{statusLabel}</Badge></div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[{ icon: MapPin, label: "Étapes validées", value: `${completed.length} / ${stops.length}` }, { icon: CheckCircle2, label: "Bars visités", value: completed.filter(s => s.stop_type === "bar").length }, { icon: Users, label: "Participants", value: detail.participants?.length ?? 0 }, { icon: Clock, label: "Durée réelle", value: duration(detail.started_at, detail.ended_at) }].map(({icon: Icon,label,value}) => <div key={label} className="rounded-xl bg-slate-950/60 p-3"><Icon className="mb-1 text-violet-300" size={17} aria-hidden /><p className="text-lg font-bold text-white">{value}</p><p className="text-xs text-slate-400">{label}</p></div>)}
        </div>
        {(detail.started_at || detail.ended_at) && <p className="text-sm text-slate-400">Début {formatFrDateTime(detail.started_at)} · Fin {formatFrDateTime(detail.ended_at)}</p>}
        {status === "started" && <Button asChild size="sm"><Link href={`/app/active/${id}`}>Reprendre le barathon</Link></Button>}
      </header>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="grid gap-4 min-w-0">
          <section className="pr-card"><h2 className="mb-3 text-lg font-bold">Parcours</h2>{!stops.length && <p className="text-slate-400 text-sm">Aucune étape.</p>}
            <ol className="grid gap-2">{stops.map((stop, index) => <li key={stop.id} className="flex gap-3 border-b border-slate-800 py-2"><span className={`flex size-8 shrink-0 items-center justify-center rounded-full ${stop.is_completed ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-800 text-slate-400"}`}>{stop.is_completed ? <CheckCircle2 size={17} aria-label="Validée" /> : index + 1}</span><div className="min-w-0"><p className="font-bold break-words">{stop.name}</p><p className="text-xs text-slate-400">{stop.stop_type === "bar" ? "Bar" : stop.stop_type === "food" ? "Restauration" : "Étape"} · {stop.is_completed ? "Validée" : "Non validée"}{stop.completed_at && ` · ${formatFrDateTime(stop.completed_at)}`}</p></div></li>)}</ol>
          </section>
          <section className="pr-card"><h2 className="mb-3 text-lg font-bold">Participants</h2><ul className="grid gap-2">{detail.participants?.map(p => <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 py-2"><span className="break-all font-semibold">{p.user.username}</span><Badge variant="muted">{p.user.id === detail.created_by_user_id ? "Organisateur" : p.role === "participant" ? "Participant" : p.role || "Participant"}</Badge></li>)}</ul></section>
        </div>
        <ExpensePanel detail={detail} {...props} />
      </div>
    </>}
  </main>;
}

export default function HistoryDetail() {
  const { id } = useParams<{ id: string }>();
  return <MemberSpace>{props => <Recap key={id} id={id} {...props} />}</MemberSpace>;
}
