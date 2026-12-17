"use client";

import { useCallback, useState } from "react";
import { useParams } from "next/navigation";
import { normalizeJoinCode } from "@/lib/barathon/types";
import GuestBarathon from "@/components/barathon/GuestBarathon";
import GuestAdmission, { guestAdmission, type ConfirmedGuest } from "@/components/admissions/GuestAdmission";

export default function JoinBarathonPage() {
  const params = useParams<{ code?: string }>();
  const code = normalizeJoinCode(params?.code ?? "");
  return <JoinEntry key={code} code={code} />;
}

function JoinEntry({ code }: { code: string }) {
  const [confirmed, setConfirmed] = useState<ConfirmedGuest | null>(null);
  const onReset = useCallback(async () => {
    const controller = new AbortController();
    try { await guestAdmission(code, "forget", controller); } catch { /* Reconciled on entry. */ }
    setConfirmed(null);
  }, [code]);
  return confirmed
    ? <GuestBarathon code={code} initial={confirmed} onReset={onReset} />
    : <GuestAdmission code={code} onConfirmed={setConfirmed} />;
}
