import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

export function Brand({ compact = false, href = "/" }: { compact?: boolean; href?: string }) {
  const size = compact ? 28 : 38;
  return (
    <Link href={href} aria-label="PubRush" className="inline-flex min-h-11 shrink-0 items-center gap-2.5">
      <Image src="/logo_artistic.png" alt="" width={size} height={size} className="rounded-xl object-contain" />
      <span className={`font-black tracking-tight text-white ${compact ? "text-lg" : "text-2xl"}`}>
        Pub<span className="text-rose-500">Rush</span>
      </span>
    </Link>
  );
}

export function Header({ children, menu, brandHref = "/" }: { children: ReactNode; menu?: ReactNode; brandHref?: string }) {
  return (
    <header className="pr-header">
      <div className="pr-bar">
        <Brand href={brandHref} />
        {children}
      </div>
      {menu}
    </header>
  );
}

export function PublicForm({ children, login = false, member = false, footer }: { children: ReactNode; login?: boolean; member?: boolean; footer?: ReactNode }) {
  return (
    <div className="pr-shell">
      <Header>
        {member ? <Link className="pr-button" href="/app">Mon espace</Link> : login
          ? <Link className="pr-button pr-invite" href="/join">Invitation</Link>
          : <Link className="pr-button" href="/login">Connexion</Link>}
      </Header>
      <main className="flex flex-1 items-center justify-center px-4 py-10 bg-[radial-gradient(ellipse_at_50%_25%,rgb(244_63_94_/_0.08),transparent_60%)]">
        <div className="pr-card w-full max-w-md shadow-2xl">{children}</div>
      </main>
      {footer}
    </div>
  );
}
