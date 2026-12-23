"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  History,
  KeyRound,
  MapPin,
  MoreHorizontal,
  Plus,
  Radio,
  Route,
  Settings2,
  Users,
} from "lucide-react";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import { Rushy, RushyBanner } from "@/components/Rushy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { request, type Summary } from "@/lib/barathon/member";
import { findCurrentStop, type BarathonDetail } from "@/lib/barathon/types";
import { formatFrDateTime } from "@/lib/dateTime";
import { WebApiError } from "@/lib/webSession";

type Lists = { active: BarathonDetail | null; upcoming: Summary[]; past: Summary[] };
const PAST_PREVIEW_LIMIT = 3;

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
      <span>{errors[kind]}</span>
      <Button size="sm" onClick={() => { setFailed(false); setRetry(value => value + 1); }}>
        Réessayer
      </Button>
    </div>
  ) : data === undefined ? (
    <RushyBanner state="loading" message="Rushy prépare la suite…" size={44} animate="bob" />
  ) : null;
  return { data, notice };
}

function participants(id: number) {
  return `/participants?barathon=${id}&from=home`;
}

function statusBadge(status: Summary["status"]) {
  if (status === "completed") return <Badge variant="success">Terminé</Badge>;
  if (status === "stopped") return <Badge variant="muted">Arrêté</Badge>;
  if (status === "failed") return <Badge variant="live">Échoué</Badge>;
  return <Badge variant="muted">Passé</Badge>;
}

function SpotlightActive({
  data: item,
  notice,
}: {
  data: BarathonDetail | null | undefined;
  notice: React.ReactNode;
}) {
  const stop = item && findCurrentStop(item.stops);
  return (
    <section
      aria-label="Barathon en cours"
      className={`pr-card flex flex-col justify-between gap-4 ${
        item
          ? "border-rose-500/40 bg-linear-to-br from-rose-500/15 via-slate-900/95 to-violet-600/15"
          : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-rose-300">
          <Radio size={14} className={item ? "text-rose-400" : "text-slate-500"} aria-hidden />
          En cours
        </span>
        {item && <Badge variant="live">Actif</Badge>}
      </div>

      {notice ?? (item ? (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-xl font-black tracking-tight text-white sm:text-2xl">
                {item.name}
              </h2>
              <p className="mt-1.5 flex items-center gap-1.5 text-sm text-slate-300">
                <MapPin size={15} className="shrink-0 text-rose-400" aria-hidden />
                <span className="truncate">
                  {stop ? `Étape en cours · ${stop.name}` : formatFrDateTime(item.start_datetime)}
                </span>
              </p>
            </div>
            <Rushy state="active" size={64} animate="float" decorative />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="primary" size="sm">
              <Link href={`/app/active/${item.id}`}>
                <Radio size={14} aria-hidden /> Reprendre le barathon
              </Link>
            </Button>
            <Button asChild size="sm">
              <Link href={`/app/history/${item.id}#depenses`}>Dépenses</Link>
            </Button>
            <Button asChild size="sm">
              <Link href={participants(item.id)}>
                <Users size={14} aria-hidden /> Voir les participants
              </Link>
            </Button>
          </div>
        </>
      ) : (
        <RushyBanner state="empty" message="Aucun barathon en cours. Rushy s’ennuie un peu…" size={52} />
      ))}
    </section>
  );
}

function SpotlightNext({
  item,
  notice,
  userId,
}: {
  item: Summary | undefined;
  notice: React.ReactNode;
  userId: number;
}) {
  const isCreator = item?.created_by_user_id === userId;
  return (
    <section
      aria-label="Prochain barathon"
      className={`pr-card flex flex-col justify-between gap-4 ${
        item
          ? "border-violet-500/35 bg-linear-to-br from-violet-500/12 via-slate-900/95 to-slate-900"
          : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-violet-300">
          <CalendarDays size={14} className={item ? "text-violet-400" : "text-slate-500"} aria-hidden />
          Prochain
        </span>
        {item && <Badge variant="upcoming">{formatFrDateTime(item.start_datetime)}</Badge>}
      </div>

      {notice ?? (item ? (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-xl font-black tracking-tight text-white sm:text-2xl">
                {item.name}
              </h2>
              <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-300">
                <span className="inline-flex items-center gap-1">
                  <Route size={14} className="text-violet-400" aria-hidden />
                  {item.stops.length} étape{item.stops.length > 1 ? "s" : ""}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Users size={14} className="text-violet-400" aria-hidden />
                  {item.participants_count} participant{item.participants_count > 1 ? "s" : ""}
                </span>
              </p>
            </div>
            <Rushy state="upcoming" size={64} decorative />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isCreator ? (
              <Button asChild variant="primary" size="sm">
                <Link href={`/app/planned/${item.id}`}>
                  <Settings2 size={14} aria-hidden /> Gérer
                </Link>
              </Button>
            ) : null}
            <Button asChild size="sm">
              <Link href={participants(item.id)}>
                <Users size={14} aria-hidden /> Voir les participants
              </Link>
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <RushyBanner state="empty" message="Aucun barathon prévu. Lance la prochaine soirée !" size={48} />
          <Button asChild size="sm" variant="outline">
            <Link href="/app/create">
              <Plus size={14} aria-hidden /> Planifier
            </Link>
          </Button>
        </div>
      ))}
    </section>
  );
}

function EventRowActions({ item, userId }: { item: Summary; userId: number }) {
  const isCreator = item.created_by_user_id === userId;
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {isCreator ? (
        <Button asChild size="sm" variant="outline">
          <Link href={`/app/planned/${item.id}`}>Gérer</Link>
        </Button>
      ) : (
        <Link
          href={participants(item.id)}
          className="inline-flex min-h-8 items-center gap-0.5 rounded-lg px-2 text-xs font-semibold text-rose-300 transition-colors hover:bg-rose-500/10 hover:text-rose-200"
        >
          Participants <ChevronRight size={14} aria-hidden />
        </Link>
      )}
      {isCreator && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Actions pour ${item.name}`}>
              <MoreHorizontal size={15} aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <Link href={`/app/planned/${item.id}`}>
                <Settings2 size={14} className="text-slate-400" aria-hidden /> Gérer la planification
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href={participants(item.id)}>
                <Users size={14} className="text-slate-400" aria-hidden /> Voir les participants
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function DashboardContent(props: MemberProps) {
  const active = useList("active", props);
  const upcoming = useList("upcoming", props);
  const past = useList("past", props);
  const [showAllPast, setShowAllPast] = useState(false);

  const nextEvent = upcoming.data?.[0];
  const otherUpcoming = upcoming.data?.slice(1) ?? [];
  const pastList = past.data ?? [];
  const visiblePast = showAllPast ? pastList : pastList.slice(0, PAST_PREVIEW_LIMIT);
  const hasMorePast = pastList.length > PAST_PREVIEW_LIMIT;

  return (
    <main className="pr-content grid content-start gap-4 sm:gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="pr-kicker">Salut, {props.user.username}</p>
          <h1 className="pr-title mt-1">Mes barathons</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm"><Link href="/app/expenses">Mes dépenses</Link></Button>
          <Button asChild variant="primary" size="sm">
            <Link href="/app/create">
              <Plus size={15} aria-hidden /> Créer un barathon
            </Link>
          </Button>
          <Button asChild variant="invite" size="sm">
            <Link href="/join">
              <KeyRound size={15} aria-hidden /> Rejoindre un barathon
            </Link>
          </Button>
        </div>
      </div>

      {/* Spotlight row: Active + Next Upcoming */}
      <div className="grid gap-4 md:grid-cols-2">
        <SpotlightActive data={active.data} notice={active.notice} />
        <SpotlightNext item={nextEvent} notice={upcoming.notice} userId={props.user.id} />
      </div>

      {/* Compact lists row */}
      <div className="grid items-start gap-4 md:grid-cols-2">
        <section className="pr-card">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <CalendarDays size={16} className="text-rose-400" aria-hidden />
              Autres à venir
            </h2>
            {upcoming.data && upcoming.data.length > 1 && (
              <Badge>{otherUpcoming.length}</Badge>
            )}
          </div>
          {upcoming.notice ?? (!otherUpcoming.length ? (
            <p className="text-sm text-slate-400">
              {nextEvent ? "Aucun autre barathon prévu." : "Aucun barathon prévu."}
            </p>
          ) : (
            <ul className="divide-y divide-slate-800/80">
              {otherUpcoming.map(item => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-white">{item.name}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-xs text-slate-400">
                      <span>{formatFrDateTime(item.start_datetime)}</span>
                      <span>{item.stops.length} étape{item.stops.length > 1 ? "s" : ""}</span>
                      <span>{item.participants_count} pers.</span>
                    </p>
                  </div>
                  <EventRowActions item={item} userId={props.user.id} />
                </li>
              ))}
            </ul>
          ))}
        </section>

        <section className="pr-card">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <History size={16} className="text-violet-400" aria-hidden />
              Historique récent
            </h2>
            {pastList.length > 0 && <Badge variant="muted">{pastList.length}</Badge>}
          </div>
          {past.notice ?? (!pastList.length ? (
            <RushyBanner state="completed" message="Tes barathons terminés apparaîtront ici." size={48} />
          ) : (
            <>
              <ul className="divide-y divide-slate-800/80">
                {visiblePast.map(item => (
                  <li key={item.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-white"><Link className="block truncate hover:text-rose-300" href={`/app/history/${item.id}`}>{item.name}</Link></h3>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-xs text-slate-400">
                        <span>{formatFrDateTime(item.start_datetime)}</span>
                        <span>{item.stops.length} étape{item.stops.length > 1 ? "s" : ""}</span>
                        <span>{item.participants_count} pers.</span>
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">{statusBadge(item.status)}<Link href={`/app/history/${item.id}`} aria-label={`Récapitulatif de ${item.name}`} className="rounded-lg p-2 text-rose-300"><ChevronRight size={17} aria-hidden /></Link></div>
                  </li>
                ))}
              </ul>
              {hasMorePast && (
                <div className="mt-3 border-t border-slate-800/80 pt-2.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full justify-center text-rose-300 hover:text-rose-200"
                    onClick={() => setShowAllPast(value => !value)}
                  >
                    {showAllPast ? (
                      <>
                        <ChevronUp size={14} aria-hidden /> Réduire
                      </>
                    ) : (
                      <>
                        <ChevronDown size={14} aria-hidden /> Voir tout ({pastList.length})
                      </>
                    )}
                  </Button>
                </div>
              )}
            </>
          ))}
        </section>
      </div>
    </main>
  );
}

export default function Dashboard() {
  return <MemberSpace>{props => <DashboardContent {...props} />}</MemberSpace>;
}
