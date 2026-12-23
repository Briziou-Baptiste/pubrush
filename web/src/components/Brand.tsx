import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

export function Brand({ compact = false, href = "/" }: { compact?: boolean; href?: string }) {
  const iconSize = compact ? 30 : 38;
  const wordmarkW = compact ? 92 : 114;
  const wordmarkH = compact ? 29 : 36;
  return (
    <Link href={href} aria-label="PubRush" className="inline-flex min-h-11 shrink-0 items-center gap-2">
      <Image
        src="/brand/rushy/rushy-hero.webp"
        alt=""
        width={iconSize}
        height={iconSize}
        priority
        unoptimized
        className="shrink-0 object-contain"
      />
      <Image
        src="/brand/logos/pubrush-wordmark-dark.svg"
        alt=""
        width={wordmarkW}
        height={wordmarkH}
        priority
        unoptimized
        className="shrink-0 object-contain"
      />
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
      <main className="flex flex-1 items-center justify-center px-4 py-10 bg-[radial-gradient(ellipse_at_50%_20%,rgb(124_58_237_/_0.14),rgb(236_72_153_/_0.07)_35%,transparent_68%)]">
        <div className="pr-card w-full max-w-md shadow-2xl border-slate-800/90">{children}</div>
      </main>
      {footer}
    </div>
  );
}
