"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DayPicker } from "react-day-picker";
import { fr } from "date-fns/locale";
import { cn } from "@/lib/utils";

export type CalendarProps = React.ComponentProps<typeof DayPicker>;

function Calendar({ className, classNames, showOutsideDays = true, ...props }: CalendarProps) {
  return (
    <DayPicker
      locale={fr}
      showOutsideDays={showOutsideDays}
      className={cn("p-1 text-slate-100", className)}
      classNames={{
        months: "flex flex-col gap-3",
        month: "flex flex-col gap-2",
        month_caption: "relative flex h-8 items-center justify-center",
        caption_label: "text-sm font-bold capitalize text-white",
        nav: "absolute inset-x-0 flex items-center justify-between px-0.5",
        button_previous:
          "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-slate-950/60 text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400",
        button_next:
          "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-slate-950/60 text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400",
        month_grid: "w-full border-collapse",
        weekdays: "grid grid-cols-7",
        weekday: "flex h-7 w-8 items-center justify-center text-[11px] font-semibold uppercase text-slate-400",
        weeks: "grid gap-0.5",
        week: "grid grid-cols-7",
        day: "flex h-8 w-8 items-center justify-center p-0 text-sm",
        day_button:
          "inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg font-medium text-slate-200 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 aria-selected:bg-linear-to-r aria-selected:from-rose-600 aria-selected:to-violet-700 aria-selected:font-bold aria-selected:text-white",
        selected: "rounded-lg",
        today: "[&>button]:border [&>button]:border-rose-500/60 [&>button]:text-rose-200",
        outside: "[&>button]:text-slate-600",
        disabled: "[&>button]:cursor-not-allowed [&>button]:opacity-35",
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation }) =>
          orientation === "left" ? (
            <ChevronLeft size={15} aria-hidden />
          ) : (
            <ChevronRight size={15} aria-hidden />
          ),
      }}
      {...props}
    />
  );
}
Calendar.displayName = "Calendar";

export { Calendar };
