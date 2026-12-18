"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import GuestBarathon from "@/components/barathon/GuestBarathon";
import { request } from "@/lib/barathon/member";
import type { BarathonDetail } from "@/lib/barathon/types";
import { WebApiError } from "@/lib/webSession";

export default function ActivePage() {
  const { id } = useParams<{ id: string }>();
  return <MemberSpace>{props => <Active key={id} id={id} {...props} />}</MemberSpace>;
}

function Active({ id, user, onSessionLost }: MemberProps & { id: string }) {
  const router = useRouter();
  const [detail, setDetail] = useState<BarathonDetail>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    if (!/^[1-9]\d*$/.test(id)) { setError(true); return; }
    request<BarathonDetail>(`/barathons/${id}`, controller).then(value => {
      if (!live) return;
      if (value.status === "planned") router.replace(`/app/planned/${id}`);
      else setDetail(value);
    }).catch(err => {
      if (!live) return;
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else setError(true);
    });
    return () => { live = false; controller.abort(); };
  }, [id, onSessionLost, router]);
  if (!detail) return <main className="pr-content"><Link href="/app">← Mes barathons</Link><p role={error ? "alert" : "status"}>{error ? "Barathon inaccessible." : "Chargement du barathon…"}</p></main>;
  return <GuestBarathon code={`member-${id}`} member={{ initialDetail: detail, onSessionLost }} onReset={() => router.replace("/app")} initial={{
    session: { user_id: user.id, username: user.username, barathon_id: detail.id, barathon_name: detail.name },
    preview: { id: detail.id, name: detail.name, status: detail.status, join_code: "", creator_username: "", stops_count: detail.stops.length, participants_count: detail.participants?.length ?? 0, start_datetime: detail.start_datetime },
    stops: detail.stops,
  }} />;
}
