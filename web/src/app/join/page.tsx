"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, Beer, KeyRound, PartyPopper } from "lucide-react";
import { normalizeJoinCode } from "@/lib/barathon/types";

export default function JoinByCodePage() {
  const router = useRouter();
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
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center selection:bg-amber-500 selection:text-slate-950">
      <header className="w-full max-w-md px-5 py-4 flex items-center justify-between border-b border-slate-900/60">
        <Link href="/" className="flex items-center gap-2 group min-h-[44px]">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-600 to-amber-400 flex items-center justify-center shadow-lg shadow-amber-500/20 group-hover:scale-105 transition-transform">
            <Beer className="w-4 h-4 text-slate-950" aria-hidden="true" />
          </div>
          <span className="text-lg font-bold tracking-tight text-white">
            Pub<span className="text-amber-400">Rush</span>
          </span>
        </Link>
      </header>

      <main className="w-full max-w-md px-4 py-8 flex-1 flex flex-col justify-center">
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-slate-900 via-slate-900/95 to-slate-950 border border-slate-800/80 p-6 shadow-2xl">
          <div className="absolute top-0 right-0 w-36 h-36 bg-amber-500/10 rounded-full blur-2xl pointer-events-none" />

          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-semibold mb-4">
            <PartyPopper className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Rejoindre un barathon</span>
          </div>

          <h1 className="text-2xl font-black text-white tracking-tight text-balance mb-2">
            Entre ton code d&apos;invitation
          </h1>
          <p className="text-sm text-slate-400 text-pretty mb-6">
            Aucun compte requis. Saisis le code partagé par l&apos;organisateur pour rejoindre la soirée depuis ton navigateur.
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
                  className="w-full min-h-[48px] pl-10 pr-4 py-3 rounded-xl bg-slate-950 border border-slate-700/80 text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 text-base font-semibold tracking-wider uppercase transition"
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
              className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold text-sm shadow-lg shadow-amber-500/25 transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>Continuer</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
