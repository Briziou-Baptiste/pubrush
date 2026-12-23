"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { Rushy } from "./Rushy";

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const InstallContext = createContext<{ prompt: InstallPrompt | null; installed: boolean; ios: boolean; clearPrompt(): void }>({
  prompt: null, installed: false, ios: false, clearPrompt() {},
});

export function PwaProvider({ children }: { children: ReactNode }) {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(false);
  const [ios, setIos] = useState(false);
  const [offline, setOffline] = useState(false);
  const [update, setUpdate] = useState(false);

  useEffect(() => {
    const display = window.matchMedia("(display-mode: standalone)");
    const checkDisplay = () => setInstalled(display.matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
    const checkNetwork = () => setOffline(!navigator.onLine);
    const capturePrompt = (event: Event) => { event.preventDefault(); setPrompt(event as InstallPrompt); };
    const didInstall = () => { setInstalled(true); setPrompt(null); };
    setIos(/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
    checkDisplay();
    checkNetwork();
    display.addEventListener("change", checkDisplay);
    window.addEventListener("online", checkNetwork);
    window.addEventListener("offline", checkNetwork);
    window.addEventListener("beforeinstallprompt", capturePrompt);
    window.addEventListener("appinstalled", didInstall);

    let disposed = false;
    let registration: ServiceWorkerRegistration | undefined;
    let installing: ServiceWorker | null = null;
    const checkWaiting = () => {
      if (!disposed && registration?.waiting && navigator.serviceWorker.controller) setUpdate(true);
    };
    const checkInstalling = () => {
      installing?.removeEventListener("statechange", checkWaiting);
      installing = registration?.installing ?? null;
      installing?.addEventListener("statechange", checkWaiting);
      checkWaiting();
    };
    const checkVersion = () => { if (document.visibilityState === "visible") void registration?.update().catch(() => {}); };
    if ("serviceWorker" in navigator && window.isSecureContext && process.env.NODE_ENV === "production") {
      void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then(value => {
        if (disposed) return;
        registration = value;
        registration.addEventListener("updatefound", checkInstalling);
        checkInstalling();
      }).catch(() => {});
      document.addEventListener("visibilitychange", checkVersion);
    }
    return () => {
      disposed = true;
      display.removeEventListener("change", checkDisplay);
      window.removeEventListener("online", checkNetwork);
      window.removeEventListener("offline", checkNetwork);
      window.removeEventListener("beforeinstallprompt", capturePrompt);
      window.removeEventListener("appinstalled", didInstall);
      document.removeEventListener("visibilitychange", checkVersion);
      registration?.removeEventListener("updatefound", checkInstalling);
      installing?.removeEventListener("statechange", checkWaiting);
    };
  }, []);

  return <InstallContext.Provider value={{ prompt, installed, ios, clearPrompt: () => setPrompt(null) }}>
    {offline && (
      <div
        role="status"
        aria-live="polite"
        className="sticky top-0 z-50 flex items-center justify-center gap-2.5 border-b border-[#EC4899]/40 bg-[#020617]/95 px-3 py-2 text-center text-xs sm:text-sm font-medium text-[#F8FAFC] backdrop-blur-md"
      >
        <Rushy state="offline" size={32} decorative />
        <span>Hors connexion. Rushy garde le cap dès que la connexion revient.</span>
      </div>
    )}
    {update && <p role="status" className="bg-slate-800 px-3 py-2 text-center text-sm text-slate-100">Mise à jour disponible. Ferme toutes les fenêtres PubRush puis rouvre l’application après ta soirée.</p>}
    {children}
  </InstallContext.Provider>;
}

export function InstallPubRush() {
  const { prompt, installed, ios, clearPrompt } = useContext(InstallContext);
  const [help, setHelp] = useState(false);
  if (installed) return null;
  async function install() {
    if (!prompt) { setHelp(value => !value); return; }
    try { await prompt.prompt(); await prompt.userChoice; } catch { setHelp(true); }
    finally { clearPrompt(); }
  }
  return <div className="grid w-full gap-2 sm:w-auto">
    <button type="button" className="pr-button pr-primary min-h-11" onClick={install} aria-expanded={!prompt ? help : undefined}>
      <Download size={18} aria-hidden />Installer PubRush
    </button>
    {help && <p role="status" className="rounded-xl border border-slate-700 bg-slate-900 p-3 text-sm text-slate-200">
      {ios ? "Dans Safari, touche Partager puis Sur l’écran d’accueil et Ajouter." : "Ouvre le menu du navigateur et choisis Installer l’application ou Ajouter à l’écran d’accueil, si cette option est disponible."}
    </p>}
  </div>;
}
