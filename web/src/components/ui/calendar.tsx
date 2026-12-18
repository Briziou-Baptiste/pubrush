"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DayPicker } from "react-day-picker";
import { fr } from "date-fns/locale";
import { cn } from "@/lib/utils";

export type CalendarProps = React.ComponentProps<typeof DayPicker>;

function Calendar({ className, classNames, labels, showOutsideDays = true, ...props }: CalendarProps) {
  return (
    <DayPicker
      locale={fr}
      showOutsideDays={showOutsideDays}
      labels={{
        labelPrevious: () => "Mois précédent",
        labelNext: () => "Mois suivant",
        ...labels,
      }}
      className={cn("p-1 text-slate-100", className)}
      classNames={{
        months: "flex flex-col gap-3",
        month: "flex flex-col gap-2",
        month_caption: "relative flex h-8 items-center justify-center",
        caption_label: "text-sm font-bold capitalize text-white",
        nav: "absolute inset-x-0 flex items-center justify-between px-0.5",
        button_previous:
          "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-slate-700 bg-slate-950/80 text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400",
        button_next:
          "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-slate-700 bg-slate-950/80 text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400",
        month_grid: "w-full border-collapse",
        weekdays: "grid grid-cols-7",
        weekday: "flex h-7 w-8 items-center justify-center text-[11px] font-semibold uppercase text-slate-300",
        weeks: "grid gap-0.5",
        week: "grid grid-cols-7",
        day: "flex h-8 w-8 items-center justify-center p-0 text-sm",
        day_button:
          "inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg font-medium text-slate-100 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400",
        selected:
          "[&>button]:bg-linear-to-r [&>button]:from-rose-600 [&>button]:to-violet-700 [&>button]:font-bold [&>button]:text-white [&>button]:hover:from-rose-500 [&>button]:hover:to-violet-600",
        today: "[&>button]:border [&>button]:border-rose-400/70 [&>button]:text-rose-200",
        outside: "[&>button]:text-slate-400",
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
