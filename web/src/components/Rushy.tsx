import Image from "next/image";
import { BRAND_TOKENS, RUSHY_TOKEN_STATES } from "../generated/brandTokens";

export type RushyState = "hero" | keyof typeof RUSHY_TOKEN_STATES;

export const RUSHY_STATES = {
  hero: {
    file: "rushy-hero",
    alt: "Rushy, la mascotte officielle de PubRush, court avec ses lunettes de soleil",
    copy: BRAND_TOKENS.tagline,
    label: BRAND_TOKENS.mascot,
  },
  ...RUSHY_TOKEN_STATES,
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
      src={`/brand/rushy/${meta.file}.webp`}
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
