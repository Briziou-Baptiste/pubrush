"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { PublicForm } from "@/components/Brand";
import { Rushy } from "@/components/Rushy";
import { ArrowRight, KeyRound, PartyPopper } from "lucide-react";
import { readWebSession } from "@/lib/webSession";
import { normalizeJoinCode } from "@/lib/barathon/types";

export default function JoinByCodePage() {
  const router = useRouter();
  const [member, setMember] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readWebSession(controller).then(session => {
      if (!controller.signal.aborted) setMember(Boolean(session && !session.user.is_guest));
    }).catch(() => {});
    return () => controller.abort();
  }, []);
  const [codeInput, setCodeInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = normalizeJoinCode(codeInput);
    if (cleaned.length < 3) {
      setError("Entre un code d'invitation valide (au moins 3 caractères).");
      return;
    }
    setError(null);
    router.push(`/join/${encodeURIComponent(cleaned)}`);
  }

  return (
    <PublicForm member={member}>
          <div className="mb-4 flex items-center gap-3">
            <Rushy state="invite" size={62} animate="wave" priority />
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#FBBF24]/10 border border-[#FBBF24]/25 text-[#FBBF24] text-xs font-semibold mb-1">
                <PartyPopper className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Rejoindre un barathon</span>
              </div>
              <h1 className="text-xl font-black text-white tracking-tight text-balance">
                Entre ton code d&apos;invitation
              </h1>
            </div>
          </div>
          <p className="text-sm text-slate-400 text-pretty mb-6">
            Saisis le code de l’organisateur pour vérifier l’invitation avant de rejoindre la soirée.
          </p>

          <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
            <div>
              <label
                htmlFor="join-code"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                Code du barathon
              </label>
              <div className="relative">
                <KeyRound
                  className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id="join-code"
                  name="join-code"
                  type="text"
                  required
                  maxLength={20}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="Ex : RUSH-42AB"
                  value={codeInput}
                  onChange={(e) => {
                    setCodeInput(e.target.value.toUpperCase());
                    if (error) setError(null);
                  }}
                  aria-invalid={error ? "true" : "false"}
                  aria-describedby={error ? "join-code-error" : undefined}
                  className="pr-field pl-10 font-semibold tracking-wider uppercase"
                />
              </div>
            </div>

            {error && (
              <p
                id="join-code-error"
                role="alert"
                className="text-xs text-red-400 font-medium"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={normalizeJoinCode(codeInput).length < 3}
              className="pr-button pr-continue"
            >
              <span>Continuer</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>
    </PublicForm>
  );
}
