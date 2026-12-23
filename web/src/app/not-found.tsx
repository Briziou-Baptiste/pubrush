import Link from "next/link";
import { Header } from "@/components/Brand";
import { Rushy, RUSHY_STATES } from "@/components/Rushy";
import Footer from "@/components/Footer";

export default function NotFound() {
  return (
    <div className="pr-shell">
      <Header>
        <Link href="/join" className="pr-button pr-invite">
          Invitation
        </Link>
      </Header>
      <main className="flex flex-1 flex-col items-center justify-center px-4 py-12 text-center">
        <div className="pr-card flex w-full max-w-md flex-col items-center gap-4 shadow-2xl">
          <Rushy state="not-found" size={148} animate="float" priority />
          <p className="pr-kicker">Erreur 404</p>
          <h1 className="pr-title">{RUSHY_STATES["not-found"].copy}</h1>
          <p className="text-sm text-slate-400">
            Ce lien n’existe pas ou a été déplacé. Reprends la route avec Rushy.
          </p>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
            <Link href="/" className="pr-button pr-primary">
              Retour à l’accueil
            </Link>
            <Link href="/app" className="pr-button">
              Mon espace
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
