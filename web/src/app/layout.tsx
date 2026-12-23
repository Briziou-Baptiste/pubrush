import { PwaProvider } from "@/components/Pwa";
import { OfflineBanner } from "@/components/OfflineBanner";
import type { Metadata, Viewport } from "next";
import "./globals.css";
import LegacyWebSessionCleanup from "@/components/LegacyWebSessionCleanup";

export const metadata: Metadata = {
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "PubRush", statusBarStyle: "black-translucent" },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/pwa-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
  title: "PubRush — Organise, vis et partage tes barathons",
  description: "Découvrez PubRush et Rushy pour organiser vos meilleurs barathons entre amis : parcours personnalisés, bars à proximité, carte interactive et dépenses partagées.",
  keywords: ["barathon", "pub crawl", "bar", "cocktails", "bière", "soirée", "amis", "dépenses", "carte interactive", "pubrush", "rushy"],
};

export const viewport: Viewport = { themeColor: "#020617" };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="fr" className="h-full antialiased font-sans">
      <body className="min-h-full flex flex-col bg-[#020617] text-[#F8FAFC]">
        <LegacyWebSessionCleanup />
        <OfflineBanner />
        <PwaProvider>{children}</PwaProvider>
      </body>
    </html>
  );
}
