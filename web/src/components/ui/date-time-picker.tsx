"use client";

import * as React from "react";
import { CalendarDays, Clock } from "lucide-react";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { parseLocalDateTimeValue, toLocalDateTimeValue } from "@/lib/dateTime";
import { cn } from "@/lib/utils";

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5);

export function DateTimePicker({
  id,
  value,
  onChange,
  disabled = false,
  required = false,
  placeholder = "Choisir date et heure",
  className,
}: {
  id?: string;
  value: string;
  onChange: (localValue: string) => void;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const selected = React.useMemo(() => parseLocalDateTimeValue(value), [value]);
  const hour = selected?.getHours() ?? 20;
  const minute = selected ? selected.getMinutes() : 0;

  function applyDate(day: Date | undefined) {
    if (!day) return;
    const next = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0);
    onChange(toLocalDateTimeValue(next));
  }

  function applyTime(nextHour: number, nextMinute: number) {
    const base = selected ?? new Date();
    const next = new Date(base.getFullYear(), base.getMonth(), base.getDate(), nextHour, nextMinute, 0, 0);
    onChange(toLocalDateTimeValue(next));
  }

  const label = selected
    ? selected.toLocaleString("fr-FR", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : placeholder;

  const minuteOptions = React.useMemo(() => {
    const set = new Set<number>(MINUTES);
    set.add(minute);
    return Array.from(set).sort((a, b) => a - b);
  }, [minute]);

  return (
    <div className={cn("grid gap-1.5", className)}>
      {/* Hidden input keeps native form validation cleanly compatible */}
      <input
        type="text"
        tabIndex={-1}
        aria-hidden="true"
        required={required}
        value={value}
        onChange={() => {}}
        className="sr-only"
      />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            disabled={disabled}
            className={cn(
              "flex min-h-11 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-left text-sm transition-colors hover:border-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:cursor-not-allowed disabled:opacity-50",
              selected ? "text-white font-medium" : "text-slate-400",
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <CalendarDays size={16} className="shrink-0 text-rose-400" aria-hidden />
              <span className="truncate capitalize">{label}</span>
            </span>
            <Clock size={14} className="shrink-0 text-slate-400" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-3" align="start">
          <div className="grid gap-3">
            <Calendar
              mode="single"
              selected={selected}
              onSelect={applyDate}
              defaultMonth={selected}
            />
            <div className="border-t border-slate-800 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                  <Clock size={13} className="text-rose-400" aria-hidden /> Heure locale
                </span>
                <div className="flex items-center gap-1.5">
                  <label className="sr-only" htmlFor={`${id ?? "dt"}-hour`}>Heure</label>
                  <select
                    id={`${id ?? "dt"}-hour`}
                    aria-label="Heure"
                    value={hour}
                    onChange={e => applyTime(Number(e.target.value), minute)}
                    className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2 text-sm font-semibold tabular-nums text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                  >
                    {HOURS.map(h => (
                      <option key={h} value={h}>{String(h).padStart(2, "0")} h</option>
                    ))}
                  </select>
                  <span className="text-slate-400 font-bold" aria-hidden>:</span>
                  <label className="sr-only" htmlFor={`${id ?? "dt"}-minute`}>Minutes</label>
                  <select
                    id={`${id ?? "dt"}-minute`}
                    aria-label="Minutes"
                    value={minute}
                    onChange={e => applyTime(hour, Number(e.target.value))}
                    className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2 text-sm font-semibold tabular-nums text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                  >
                    {minuteOptions.map(m => (
                      <option key={m} value={m}>{String(m).padStart(2, "0")}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {[
                  { label: "18:00", h: 18, m: 0 },
                  { label: "19:30", h: 19, m: 30 },
                  { label: "20:00", h: 20, m: 0 },
                  { label: "21:00", h: 21, m: 0 },
                ].map(preset => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => applyTime(preset.h, preset.m)}
                    className={cn(
                      "cursor-pointer rounded-md border px-2 py-1 text-[11px] font-semibold tabular-nums transition-colors",
                      hour === preset.h && minute === preset.m
                        ? "border-rose-500/60 bg-rose-500/20 text-rose-200"
                        : "border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white",
                    )}
                  >
                    {preset.label}
                  </button>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  className="ml-auto"
                  onClick={() => setOpen(false)}
                >
                  OK
                </Button>
              </div>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
