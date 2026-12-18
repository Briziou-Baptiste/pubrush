"use client";

import * as React from "react";
import { AlertTriangle, CalendarDays, Clock } from "lucide-react";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import {
  formatUtcOffset,
  formatWallTime,
  inspectPickerValue,
  resolveLocalWallTime,
  type WallTimeParts,
} from "@/lib/dateTime";
import { cn } from "@/lib/utils";

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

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
  onChange: (nextValue: string) => void;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const inspected = React.useMemo(() => inspectPickerValue(value), [value]);
  const parts = inspected.parts;
  const resolution = inspected.resolution;
  const exactInstant = inspected.exactInstant;

  const selectedDay = React.useMemo(
    () => (parts ? new Date(parts.year, parts.month - 1, parts.day, 12, 0, 0, 0) : undefined),
    [parts],
  );

  const hour = parts?.hour ?? 20;
  const minute = parts?.minute ?? 0;

  function emitWallTime(nextParts: WallTimeParts) {
    const resolved = resolveLocalWallTime(nextParts);
    if (resolved.status === "valid") {
      onChange(resolved.instant.toISOString());
    } else {
      // Keep raw wall time so the user sees the DST warning and must resolve it explicitly.
      onChange(formatWallTime(nextParts));
    }
  }

  function applyDate(day: Date | undefined) {
    if (!day) return;
    emitWallTime({
      year: day.getFullYear(),
      month: day.getMonth() + 1,
      day: day.getDate(),
      hour,
      minute,
    });
  }

  function applyTime(nextHour: number, nextMinute: number) {
    const now = new Date();
    const base: WallTimeParts = parts ?? {
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
      hour: 20,
      minute: 0,
    };
    emitWallTime({ ...base, hour: nextHour, minute: nextMinute });
  }

  const label = React.useMemo(() => {
    if (!parts) return placeholder;
    if (exactInstant) {
      const base = exactInstant.toLocaleString("fr-FR", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
      if (resolution?.status === "ambiguous") {
        return `${base} (${formatUtcOffset(exactInstant)})`;
      }
      return base;
    }
    const dayDate = new Date(parts.year, parts.month - 1, parts.day, 12, 0, 0, 0);
    const dayText = dayDate.toLocaleDateString("fr-FR", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    const timeText = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
    return `${dayText}, ${timeText}`;
  }, [parts, exactInstant, resolution, placeholder]);

  const isNonexistent = resolution?.status === "nonexistent";
  const isAmbiguous = resolution?.status === "ambiguous";
  const needsOccurrenceChoice = isAmbiguous && !exactInstant;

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
            aria-invalid={isNonexistent || needsOccurrenceChoice || undefined}
            className={cn(
              "flex min-h-11 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border bg-slate-950 px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:cursor-not-allowed disabled:opacity-50",
              isNonexistent || needsOccurrenceChoice
                ? "border-amber-500/70 text-amber-200 hover:border-amber-400"
                : parts
                  ? "border-slate-700 text-white font-medium hover:border-slate-600"
                  : "border-slate-700 text-slate-400 hover:border-slate-600",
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
              selected={selectedDay}
              onSelect={applyDate}
              defaultMonth={selectedDay}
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
                    {MINUTES.map(m => (
                      <option key={m} value={m}>{String(m).padStart(2, "0")}</option>
                    ))}
                  </select>
                </div>
              </div>

              {isNonexistent && (
                <div
                  role="alert"
                  className="mt-2.5 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-200"
                >
                  <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" aria-hidden />
                  <span>
                    Heure locale inexistante (passage à l’heure d’été). Choisis une autre heure.
                  </span>
                </div>
              )}

              {isAmbiguous && resolution.matches.length > 1 && (
                <div className="mt-2.5 grid gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-100">
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" aria-hidden />
                    <span>
                      Heure locale ambiguë (passage à l’heure d’hiver). Choisis l’occurrence :
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {resolution.matches.map((match, idx) => {
                      const iso = match.toISOString();
                      const active = exactInstant?.getTime() === match.getTime();
                      return (
                        <button
                          key={iso}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onChange(iso)}
                          className={cn(
                            "cursor-pointer rounded-md border px-2 py-1 text-[11px] font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400",
                            active
                              ? "border-rose-400 bg-rose-500/25 text-white"
                              : "border-slate-700 bg-slate-950 text-slate-200 hover:border-amber-400/60",
                          )}
                        >
                          {idx === 0 ? "1re" : "2e"} · {formatUtcOffset(match)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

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
