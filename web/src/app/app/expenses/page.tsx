"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import { Rushy, RushyBanner } from "@/components/Rushy";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/barathon/member";
import { euros, type PersonalBalance } from "@/lib/barathon/expenses";
import { WebApiError } from "@/lib/webSession";

function Balances({ onSessionLost }: MemberProps) {
  const [items, setItems] = useState<PersonalBalance[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    request<PersonalBalance[]>("/barathons/my/balances", controller).then(data => {
      if (live) { setItems(data); setFailed(false); }
    }).catch(err => {
      if (!live) return;
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else setFailed(true);
    });
    return () => { live = false; controller.abort(); };
  }, [retry, onSessionLost]);
  return <main className="pr-content grid content-start gap-4">
    <Link href="/app" className="text-sm font-bold text-rose-300">← Mes barathons</Link>
    <div className="flex items-center gap-3">
      <Rushy state="expenses" size={56} priority />
      <div>
        <h1 className="pr-title">Mes dépenses</h1>
        <p className="text-sm text-slate-400">Les comptes sont clairs, sans prise de tête.</p>
      </div>
    </div>
    <section className="pr-card grid gap-3"><h2 className="text-lg font-bold">Dettes et créances</h2>
      {failed ? <><p role="alert">Impossible de charger tes dépenses.</p><Button onClick={() => {setFailed(false); setRetry(v => v+1);}}>Réessayer</Button></> : !items ? <RushyBanner state="loading" message="Rushy vérifie les comptes…" size={48} animate="bob" /> : items.length === 0 ? <RushyBanner state="expenses" message="Aucune dette ou créance en cours." size={52} /> : <ul className="divide-y divide-slate-800">{items.map(item => <li key={item.barathon_id}><Link href={`/app/history/${item.barathon_id}#depenses`} className="flex min-h-14 items-center justify-between gap-3 py-3"><div className="min-w-0"><p className="font-bold break-words">{item.barathon_name}</p><p className={item.balance > 0 ? "text-emerald-300" : "text-rose-300"}>{item.balance > 0 ? "On te doit" : "Tu dois"} {euros(Math.abs(item.balance))}</p></div><ChevronRight size={18} aria-hidden className="shrink-0 text-slate-400" /></Link></li>)}</ul>}
    </section>
  </main>;
}
export default function ExpensesPage() { return <MemberSpace>{props => <Balances {...props} />}</MemberSpace>; }
