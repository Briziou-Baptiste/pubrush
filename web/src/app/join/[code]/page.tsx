"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PublicForm } from "@/components/Brand";
import { readWebSession } from "@/lib/webSession";
import { useParams } from "next/navigation";
import { normalizeJoinCode } from "@/lib/barathon/types";
import MemberAdmission from "@/components/admissions/MemberAdmission";
import GuestBarathon from "@/components/barathon/GuestBarathon";
import GuestAdmission, { guestAdmission, type ConfirmedGuest } from "@/components/admissions/GuestAdmission";

export default function JoinBarathonPage() {
  const params = useParams<{ code?: string }>();
  const code = normalizeJoinCode(params?.code ?? "");
  return <JoinEntry key={code} code={code} />;
}

function JoinEntry({ code }: { code: string }) {
  // An approved admission can immediately replace the browser's member cookie.
  const [entry, setEntry] = useState<"checking" | "member" | "guest" | "error">("checking");
  const [memberId, setMemberId] = useState<number>();
  const [allowMemberReplace, setAllowMemberReplace] = useState(false);
  const [confirmed, setConfirmed] = useState<ConfirmedGuest | null>(null);
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    readWebSession(controller).then(session => {
      if (current) { setMemberId(session && !session.user.is_guest ? session.user.id : undefined); setEntry(session && !session.user.is_guest ? "member" : "guest"); }
    }).catch(() => { if (current) setEntry("error"); });
    return () => { current = false; controller.abort(); };
  }, []);

  useEffect(() => {
    if (entry !== "guest" || allowMemberReplace || confirmed) return;
    let active: AbortController | undefined;
    function check() {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      void readWebSession(controller).then(session => {
        if (active === controller && session && !session.user.is_guest) { setMemberId(session.user.id); setEntry("member"); }
      }).catch(() => { /* Re-checked before creating or replacing the session. */ });
    }
    window.addEventListener("focus", check);
    return () => {
      active?.abort();
      window.removeEventListener("focus", check);
    };
  }, [entry, allowMemberReplace, confirmed]);

  const onMemberSession = useCallback((id: number) => { setMemberId(id); setEntry("member"); }, []);
  const onReset = useCallback(async () => {
    const controller = new AbortController();
    try { await guestAdmission(code, "forget", controller); } catch { /* Reconciled on entry. */ }
    setAllowMemberReplace(false);
    setConfirmed(null);
  }, [code]);
  if (entry === "checking") return <PublicForm><p role="status">Vérification de la session…</p></PublicForm>;
  if (entry === "error") return <PublicForm>
    <p role="alert">Impossible de vérifier ta session.</p>
    <button className="pr-button mt-4" onClick={() => window.location.reload()}>Réessayer</button>
  </PublicForm>;
  if (entry === "member" && memberId !== undefined) return <MemberAdmission code={code} userId={memberId} onGuest={() => {
    if (window.confirm("Une fois admis en invité, tu quitteras ta session membre dans ce navigateur. Continuer ?")) {
      setAllowMemberReplace(true); setEntry("guest");
    }
  }} />;
  if (entry === "member") return <PublicForm>
    <h1 className="text-2xl font-bold">Rejoindre en invité ?</h1>
    <p className="my-5 text-slate-300">Une fois admis, tu quitteras ta session membre dans ce navigateur. Cette participation ne sera pas liée à ton compte.</p>
    <div className="grid gap-3">
      <Link href="/app" className="pr-button pr-primary">Retour à mon espace</Link>
      <button className="pr-button pr-invite" onClick={() => { setAllowMemberReplace(true); setEntry("guest"); }}>Continuer en invité</button>
    </div>
  </PublicForm>;
  return confirmed
    ? <GuestBarathon code={code} initial={confirmed} onReset={onReset} />
    : <GuestAdmission code={code} onConfirmed={setConfirmed} allowMemberReplace={allowMemberReplace} onMemberSession={onMemberSession} />;
}
