"use client";

import { useEffect, useState } from "react";
import { Rushy } from "./Rushy";

export function OfflineBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const sync = () => setOffline(typeof navigator !== "undefined" && !navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="sticky top-0 z-50 flex items-center justify-center gap-2.5 border-b border-rose-500/40 bg-slate-950/95 px-4 py-2 text-xs font-semibold text-rose-100 backdrop-blur-md"
    >
      <Rushy state="offline" size={30} decorative />
      <span>Hors ligne — Rushy garde le cap dès que la connexion revient.</span>
    </div>
  );
}
