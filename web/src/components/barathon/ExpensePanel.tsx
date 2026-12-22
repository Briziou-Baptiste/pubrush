"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type { MemberProps } from "@/components/MemberSpace";
import { request } from "@/lib/barathon/member";
import { calculateSimplifiedDebts } from "@/lib/barathon/debt";
import { canRecordExpenses, euros, parseExpenseAmount, type ExpenseReport } from "@/lib/barathon/expenses";
import { WebApiError } from "@/lib/webSession";
import { formatFrDateTime } from "@/lib/dateTime";
import type { BarathonDetail } from "@/lib/barathon/types";

const inputClass = "min-h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-white";

export default function ExpensePanel({ detail, user, onSessionLost }: MemberProps & { detail: BarathonDetail }) {
  const [report, setReport] = useState<ExpenseReport>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const mutation = useRef<AbortController | null>(null);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [payer, setPayer] = useState(user.id);
  const [beneficiaries, setBeneficiaries] = useState<number[]>([]);
  const route = `/barathons/${detail.id}/expenses`;
  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    request<ExpenseReport>(route, controller).then(data => {
      if (live) { setReport(data); setError(""); }
    }).catch(err => {
      if (!live) return;
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else { setReport(undefined); setError("Impossible de charger les dépenses."); }
    });
    return () => { live = false; controller.abort(); };
  }, [route, reload, onSessionLost]);
  useEffect(() => () => { mutation.current?.abort(); mutation.current = null; }, []);

  function refresh() { setReport(undefined); setReload(v => v + 1); }
  async function record(payload: object) {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setSaving(true); setError("");
    try {
      await request(route, controller, "POST", payload, user.id);
      if (mutation.current !== controller) return;
      setOpen(false); setAmount(""); setDescription(""); refresh();
    } catch (err) {
      if (mutation.current !== controller) return;
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else {
        setOpen(false); setReport(undefined);
        setError("Enregistrement non confirmé. Actualise les dépenses avant de réessayer.");
      }
    } finally {
      if (mutation.current === controller) { mutation.current = null; setSaving(false); }
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = parseExpenseAmount(amount);
    if (parsed === null || !beneficiaries.length) { setError("Saisis un montant positif avec deux décimales au maximum et sélectionne les bénéficiaires."); return; }
    void record({ amount: parsed, description: description.trim() || undefined, payer_user_id: payer, beneficiary_user_ids: beneficiaries });
  }
  const editable = canRecordExpenses(detail.status);
  const debts = report ? calculateSimplifiedDebts(report.balances) : [];
  return <section id="depenses" className="pr-card grid gap-4 min-w-0 scroll-mt-20" aria-label="Dépenses">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-bold text-white">Dépenses</h2>
      <Button size="sm" disabled={saving} onClick={refresh}>Actualiser</Button>
    </div>
    {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
    {!report ? (!error && <p role="status">Chargement des dépenses…</p>) : <>
      <div className="grid gap-2">
        <h3 className="font-bold">Soldes des participants</h3>
        {report.balances.map(b => <div key={b.user_id} className="flex items-center justify-between gap-3 border-b border-slate-800 py-2">
          <div className="min-w-0"><p className="break-words font-semibold">{b.username}{b.user_id === user.id && " (toi)"}</p><p className="text-xs text-slate-400">Payé {euros(b.paid_amount)} · Part {euros(b.debt_amount)}</p></div>
          <span className={`shrink-0 font-bold tabular-nums ${b.balance < 0 ? "text-rose-300" : "text-emerald-300"}`}>{euros(b.balance)}</span>
        </div>)}
      </div>
      {editable && !open && report.balances.length > 0 && <Button variant="primary" disabled={saving} onClick={() => {
        setPayer(report.balances.find(b => b.user_id === user.id)?.user_id ?? report.balances[0].user_id);
        setBeneficiaries(report.balances.map(b => b.user_id)); setOpen(true); setError("");
      }}>Ajouter une dépense</Button>}
      {editable && open && <form onSubmit={submit} className="grid gap-3 rounded-xl border border-slate-700 p-3">
        <label className="grid gap-1 text-sm">Montant (€)<input required inputMode="decimal" className={inputClass} value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <label className="grid gap-1 text-sm">Description<input maxLength={255} className={inputClass} value={description} onChange={e => setDescription(e.target.value)} /></label>
        <label className="grid gap-1 text-sm">Payeur<select className={inputClass} value={payer} onChange={e => setPayer(Number(e.target.value))}>{report.balances.map(b => <option key={b.user_id} value={b.user_id}>{b.username}</option>)}</select></label>
        <fieldset disabled={saving} className="grid gap-1"><legend className="mb-1 text-sm font-bold">Bénéficiaires (parts égales)</legend>
          <Button type="button" size="sm" onClick={() => setBeneficiaries(beneficiaries.length === report.balances.length ? [] : report.balances.map(b => b.user_id))}>{beneficiaries.length === report.balances.length ? "Tout décocher" : "Tout cocher"}</Button>
          {report.balances.map(b => <label key={b.user_id} className="flex min-h-10 items-center gap-2"><input type="checkbox" checked={beneficiaries.includes(b.user_id)} onChange={e => setBeneficiaries(previous => e.target.checked ? [...previous, b.user_id] : previous.filter(id => id !== b.user_id))} />{b.username}</label>)}
        </fieldset>
        <div className="flex flex-wrap gap-2"><Button variant="primary" disabled={saving} type="submit">Enregistrer</Button><Button disabled={saving} type="button" onClick={() => setOpen(false)}>Annuler</Button></div>
      </form>}
      <div className="grid gap-2"><h3 className="font-bold">Remboursements proposés</h3>
        {debts.map(debt => <div key={`${debt.debtorId}-${debt.creditorId}`} className="rounded-lg bg-slate-950/60 p-3 text-sm">
          <p>{debt.debtorName} doit à {debt.creditorName} <strong className="text-white">{euros(debt.amount)}</strong></p>
          {editable && debt.debtorId === user.id && <Button size="sm" className="mt-2" disabled={saving} onClick={() => {
            if (window.confirm(`Confirmer le remboursement de ${euros(debt.amount)} à ${debt.creditorName} déjà effectué ?`)) void record({ payer_user_id: debt.debtorId, amount: Number(debt.amount.toFixed(2)), description: `Remboursement à ${debt.creditorName}`, beneficiary_user_ids: [debt.creditorId], is_refund: true });
          }}>Enregistrer le remboursement</Button>}
        </div>)}
        {!debts.length && <p className="text-sm text-slate-400">Aucun remboursement proposé.</p>}
      </div>
      <div className="grid gap-2"><h3 className="font-bold">Historique des dépenses ({report.expenses.length})</h3>
        {!report.expenses.length && <p className="text-sm text-slate-400">Aucune dépense enregistrée.</p>}
        {report.expenses.map(exp => <div key={exp.id} className="flex items-start justify-between gap-3 border-b border-slate-800 py-2 text-sm">
          <div className="min-w-0 break-words"><p className="font-semibold">{exp.description || (exp.is_refund ? "Remboursement" : "Dépense partagée")}</p><p className="text-xs text-slate-400">{exp.payer_username} · {formatFrDateTime(exp.created_at)} · {exp.is_refund ? "Remboursement" : `${exp.beneficiary_user_ids.length} bénéficiaire(s)`}</p></div><strong className="shrink-0 tabular-nums">{euros(exp.amount)}</strong>
        </div>)}
      </div>
    </>}
  </section>;
}
