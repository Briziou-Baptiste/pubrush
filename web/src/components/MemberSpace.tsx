"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { House, Menu, Plus, Shield, UserRound, Users } from "lucide-react";
import { readWebSession, type WebUser } from "@/lib/webSession";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Header } from "./Brand";
import { RushyBanner } from "./Rushy";

const desktopPrimaryLinks = [
  { href: "/app", label: "Accueil", icon: House },
  { href: "/participants", label: "Participants", icon: Users },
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

  const originMatch = pathname.match(/^\/app\/(active|planned)\/([1-9]\d*)$/);
  const participantsHref = originMatch ? `/participants?barathon=${originMatch[2]}&from=${originMatch[1]}`
    : pathname === "/profile" ? "/participants?from=profile"
    : pathname === "/app/create" ? "/participants?from=create" : "/participants";
  const initial = user?.username?.trim().charAt(0).toUpperCase() || "P";

  return (
    <div className="pr-shell">
      <Header>
        {user && (
          <div className="flex items-center gap-2">
            {/* Compact desktop primary navigation; secondary & admin links live in the menu */}
            <nav aria-label="Espace personnel" className="hidden items-center gap-1 md:flex">
              {desktopPrimaryLinks.map(({ href, label, icon: Icon }) => {
                const active = href === "/app" ? pathname === "/app" : pathname.startsWith(href);
                return (
                  <Link
                    key={href}
                    href={href === "/participants" ? participantsHref : href}
                    prefetch={false}
                    aria-current={active ? "page" : undefined}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-white aria-[current=page]:bg-rose-500/15 aria-[current=page]:text-rose-300"
                  >
                    <Icon size={15} aria-hidden />
                    <span>{label}</span>
                  </Link>
                );
              })}
            </nav>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Menu utilisateur"
                  className="inline-flex min-h-11 md:min-h-10 cursor-pointer items-center gap-2 rounded-full border border-slate-700/80 bg-slate-900/90 py-1 pl-1 pr-2.5 text-sm font-medium text-slate-100 transition-colors hover:border-slate-600 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                >
                  <span className="inline-flex size-7 items-center justify-center rounded-full bg-linear-to-br from-rose-600 to-violet-700 text-xs font-bold text-white">
                    {initial}
                  </span>
                  <span className="hidden max-w-28 truncate md:inline">{user.username}</span>
                  <Menu size={16} className="text-slate-300" aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56 [&_[role=menuitem]]:min-h-11 md:[&_[role=menuitem]]:min-h-9">
                <DropdownMenuLabel className="flex flex-col gap-0.5">
                  <span className="truncate text-sm font-bold text-white">{user.username}</span>
                  <span className="truncate text-[11px] font-normal text-slate-400">{user.email}</span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <div className="md:hidden">
                  <DropdownMenuItem asChild>
                    <Link href="/app" prefetch={false}>
                      <House size={15} className="text-slate-400" aria-hidden /> Accueil
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href={participantsHref} prefetch={false}>
                      <Users size={15} className="text-slate-400" aria-hidden /> Participants
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </div>
                <DropdownMenuItem asChild>
                  <Link href="/app/create" prefetch={false}>
                    <Plus size={15} className="text-rose-400" aria-hidden /> Créer un barathon
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/app/expenses" prefetch={false}>Mes dépenses</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/profile" prefetch={false}>
                    <UserRound size={15} className="text-slate-400" aria-hidden /> Profil
                  </Link>
                </DropdownMenuItem>
                {user.is_admin && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild>
                      <Link href="/admin" prefetch={false}>
                        <Shield size={15} className="text-violet-400" aria-hidden /> Administration
                      </Link>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </Header>

      {user ? (
        <div className="flex flex-1 flex-col" key={user.id}>
          {children({ user, onSessionLost })}
        </div>
      ) : (
        <main className="pr-content">
          {failed ? (
            <>
              <p role="alert">Impossible de vérifier ta session.</p>
              <button className="pr-button mt-4" onClick={() => setRetry(value => value + 1)}>
                Réessayer
              </button>
            </>
          ) : (
            <RushyBanner state="loading" message="Rushy ouvre ton espace…" size={56} animate="bob" className="py-6" />
          )}
        </main>
      )}
    </div>
  );
}
