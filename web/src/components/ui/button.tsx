import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "border border-slate-700/90 bg-slate-800/90 text-slate-100 hover:border-slate-600 hover:bg-slate-700/90",
        primary:
          "border border-transparent bg-linear-to-r from-rose-600 to-violet-700 bg-origin-border text-white shadow-sm shadow-rose-950/50 hover:from-rose-500 hover:to-violet-600",
        invite:
          "border border-amber-500/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 hover:text-amber-100",
        destructive:
          "border border-rose-500/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25 hover:text-rose-100",
        ghost:
          "border border-transparent bg-transparent text-slate-300 hover:bg-slate-800/80 hover:text-white",
        outline:
          "border border-slate-700 bg-slate-950/60 text-slate-100 hover:border-rose-400/50 hover:bg-slate-900",
      },
      size: {
        default: "min-h-10 px-3.5 py-2",
        sm: "min-h-8 rounded-lg px-2.5 py-1 text-xs",
        lg: "min-h-11 px-5 py-2.5 text-sm",
        icon: "h-11 w-11 p-0 sm:h-9 sm:w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
