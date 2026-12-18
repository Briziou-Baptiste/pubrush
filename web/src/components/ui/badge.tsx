import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-wide transition-colors",
  {
    variants: {
      variant: {
        default: "border-slate-700/80 bg-slate-800/80 text-slate-200",
        live: "border-rose-500/40 bg-rose-500/15 text-rose-300",
        upcoming: "border-violet-500/40 bg-violet-500/15 text-violet-200",
        invite: "border-amber-500/40 bg-amber-500/15 text-amber-200",
        success: "border-emerald-500/35 bg-emerald-500/15 text-emerald-300",
        muted: "border-slate-800 bg-slate-900 text-slate-300",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
