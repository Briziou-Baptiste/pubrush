import { PwaProvider } from "@/components/Pwa";
import type { Metadata, Viewport } from "next";
import "./globals.css";
import LegacyWebSessionCleanup from "@/components/LegacyWebSessionCleanup";

export const metadata: Metadata = {
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "PubRush", statusBarStyle: "black-translucent" },
  icons: { apple: "/apple-touch-icon.png" },
  title: "PubRush - Organisez vos meilleurs barathons entre amis",
  description: "Découvrez PubRush, l'application mobile ultime pour organiser et vivre vos meilleurs barathons (pub crawls). Créez des parcours personnalisés, découvrez des bars à proximité sur la carte interactive, et gérez vos dépenses partagées.",
  keywords: ["barathon", "pub crawl", "bar", "cocktails", "bière", "soirée", "amis", "dépenses", "carte interactive", "pubrush"],
};

export const viewport: Viewport = { themeColor: "#020617" };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="fr" className="h-full antialiased font-sans">
      <body className="min-h-full flex flex-col bg-slate-950 text-slate-100"><LegacyWebSessionCleanup /><PwaProvider>{children}</PwaProvider></body>
    </html>
  );
}
