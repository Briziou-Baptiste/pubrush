"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { House, Shield, UserRound, Users } from "lucide-react";
import { readWebSession, type WebUser } from "@/lib/webSession";
import { Header } from "./Brand";

const links = [
  { href: "/app", label: "Accueil", icon: House },
  { href: "/participants", label: "Participants", icon: Users },
  { href: "/profile", label: "Profil", icon: UserRound },
  { href: "/admin", label: "Administration", icon: Shield },
];

export type MemberProps = { user: WebUser; onSessionLost: () => void };

export default function MemberSpace({ children }: { children: (props: MemberProps) => ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<WebUser | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const onSessionLost = useCallback(() => {
    setUser(null);
    router.replace("/login");
  }, [router]);

  useEffect(() => {
    let current: AbortController | undefined;
    let expiry: ReturnType<typeof setTimeout>;
    function verify() {
      current?.abort();
      const request = new AbortController();
      current = request;
      clearTimeout(expiry);
      void readWebSession(request).then(session => {
        if (request !== current) return;
        if (!session || session.user.is_guest) return onSessionLost();
        setFailed(false);
        setUser(session.user);
        expiry = setTimeout(verify, Math.min(session.recheckInMs, 2_147_483_647));
      }).catch(() => {
        if (request !== current) return;
        setUser(null);
        setFailed(true);
      });
    }
    function resume(event: PageTransitionEvent) {
      if (event.persisted) verify();
    }
    verify();
    window.addEventListener("focus", verify);
    window.addEventListener("pageshow", resume);
    return () => {
      current?.abort();
      current = undefined;
      clearTimeout(expiry);
      window.removeEventListener("focus", verify);
      window.removeEventListener("pageshow", resume);
    };
  }, [onSessionLost, retry]);

  return (
    <div className="pr-shell">
      <Header brandHref="/app">
        {user && <nav aria-label="Espace personnel" className="flex w-full justify-between gap-1 pb-2 pt-1 md:pt-0 md:w-auto md:pb-0">
          {links.filter(link => link.href !== "/admin" || user.is_admin).map(({ href, label, icon: Icon }) =>
            <Link key={href} href={href} prefetch={false} aria-current={pathname === href ? "page" : undefined}
              className="inline-flex min-h-11 min-w-11 flex-col items-center justify-center gap-1 rounded-xl px-1 text-[11px] font-semibold text-slate-300 hover:text-white aria-[current=page]:bg-rose-500/10 aria-[current=page]:text-rose-400 sm:flex-row sm:gap-2 sm:px-3 sm:text-sm">
              <Icon size={17} aria-hidden />{label}
            </Link>)}
        </nav>}
      </Header>
      {user ? <div className="flex flex-1 flex-col" key={user.id}>{children({ user, onSessionLost })}</div>
        : <main className="pr-content">{failed ? <>
          <p role="alert">Impossible de vérifier ta session.</p>
          <button className="pr-button mt-4" onClick={() => setRetry(value => value + 1)}>Réessayer</button>
        </> : <p role="status">Chargement de ton espace…</p>}</main>}
    </div>
  );
}
