import Image from "next/image";

export type RushyState =
  | "hero"
  | "loading"
  | "searching"
  | "upcoming"
  | "active"
  | "completed"
  | "empty"
  | "not-found"
  | "offline"
  | "invite"
  | "expenses";

export type RushyMeta = {
  src: string;
  alt: string;
  copy: string;
  label: string;
};

export const RUSHY_STATES: Record<RushyState, RushyMeta> = {
  hero: {
    src: "/brand/rushy/rushy-hero.webp",
    alt: "Rushy, la mascotte officielle de PubRush, court avec ses lunettes de soleil",
    copy: "Organise • Vis • Partage tes barathons",
    label: "Rushy",
  },
  loading: {
    src: "/brand/rushy/rushy-loading.webp",
    alt: "Rushy court en regardant sa montre",
    copy: "Rushy prépare la suite…",
    label: "Chargement",
  },
  searching: {
    src: "/brand/rushy/rushy-searching.webp",
    alt: "Rushy consulte une carte avec un repère rose",
    copy: "On repère les meilleurs spots autour de toi.",
    label: "Recherche de bars",
  },
  upcoming: {
    src: "/brand/rushy/rushy-upcoming.webp",
    alt: "Rushy porte sa casquette rose et son sac violet, prêt à partir",
    copy: "Tout est prêt pour le départ !",
    label: "Barathon à venir",
  },
  active: {
    src: "/brand/rushy/rushy-active.webp",
    alt: "Rushy court à toute allure avec ses lunettes de soleil",
    copy: "C’est parti ! Profite de chaque étape.",
    label: "Barathon en cours",
  },
  completed: {
    src: "/brand/rushy/rushy-completed.webp",
    alt: "Rushy saute de joie en levant son verre",
    copy: "Bravo, barathon terminé !",
    label: "Barathon terminé",
  },
  empty: {
    src: "/brand/rushy/rushy-empty.webp",
    alt: "Rushy fait une sieste sur un pouf violet",
    copy: "Rushy s’ennuie un peu… Lance un barathon !",
    label: "Aucun barathon",
  },
  "not-found": {
    src: "/brand/rushy/rushy-not-found.webp",
    alt: "Rushy hésite devant un panneau 404",
    copy: "Oups, cette étape est introuvable.",
    label: "Erreur 404",
  },
  offline: {
    src: "/brand/rushy/rushy-offline.webp",
    alt: "Rushy regarde son téléphone hors ligne",
    copy: "Connexion perdue. Rushy garde le cap dès qu’elle revient.",
    label: "Hors ligne",
  },
  invite: {
    src: "/brand/rushy/rushy-invite.webp",
    alt: "Rushy fait signe de la main pour inviter ses amis",
    copy: "Ramène ta bande, la soirée commence ici !",
    label: "Invitation",
  },
  expenses: {
    src: "/brand/rushy/rushy-expenses.webp",
    alt: "Rushy pointe une calculatrice violette affichant le symbole euro",
    copy: "Les comptes sont clairs, sans prise de tête.",
    label: "Dépenses",
  },
};

export type RushyAnimation = "none" | "bob" | "float" | "cheer" | "wave";

const ANIMATION_CLASS: Record<RushyAnimation, string> = {
  none: "",
  bob: "rushy-anim-bob",
  float: "rushy-anim-float",
  cheer: "rushy-anim-cheer",
  wave: "rushy-anim-wave",
};

export function Rushy({
  state,
  size = 80,
  animate = "none",
  decorative = false,
  priority = false,
  className = "",
}: {
  state: RushyState;
  size?: number;
  animate?: RushyAnimation;
  decorative?: boolean;
  priority?: boolean;
  className?: string;
}) {
  const meta = RUSHY_STATES[state];
  return (
    <Image
      src={meta.src}
      alt={decorative ? "" : meta.alt}
      width={size}
      height={size}
      priority={priority}
      unoptimized
      className={`shrink-0 object-contain select-none ${ANIMATION_CLASS[animate]} ${className}`}
    />
  );
}

export function RushyBanner({
  state,
  message,
  size = 64,
  animate = "none",
  className = "",
}: {
  state: RushyState;
  message?: string;
  size?: number;
  animate?: RushyAnimation;
  className?: string;
}) {
  const meta = RUSHY_STATES[state];
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <Rushy state={state} size={size} animate={animate} decorative />
      <p className="text-sm font-medium leading-snug text-slate-300">
        {message ?? meta.copy}
      </p>
    </div>
  );
}
