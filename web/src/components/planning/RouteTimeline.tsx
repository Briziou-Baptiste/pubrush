"use client";

import { useState, type DragEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  Footprints,
  GripVertical,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatDistance,
  formatWalkingMinutes,
  getVenueKey,
  summarizeRoute,
  type RouteSegment,
} from "@/lib/barathon/routing";

export type TimelineStop = {
  id: string | number;
  name: string;
  street?: string;
  city?: string;
  latitude: number;
  longitude: number;
};

type RouteTimelineProps = {
  stops: TimelineStop[];
  segments: RouteSegment[];
  mode?: "edit" | "planned" | "readonly";
  busy?: boolean;
  highlightedKey?: string | null;
  onHighlight?: (key: string | null) => void;
  onMove?: (fromIndex: number, toIndex: number) => void;
  onRemove?: (stop: TimelineStop) => void;
  onReplace?: (stop: TimelineStop) => void;
  onOptimize?: () => void;
};

export default function RouteTimeline({
  stops,
  segments,
  mode = "readonly",
  busy = false,
  highlightedKey = null,
  onHighlight,
  onMove,
  onRemove,
  onReplace,
  onOptimize,
}: RouteTimelineProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const summary = summarizeRoute(segments);
  const canDrag = mode === "edit" && Boolean(onMove) && stops.length > 1;

  function handleDragStart(event: DragEvent<HTMLLIElement>, index: number) {
    if (!canDrag) return;
    setDragIndex(index);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(index));
  }

  function handleDragOver(event: DragEvent<HTMLLIElement>, index: number) {
    if (!canDrag || dragIndex === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (overIndex !== index) setOverIndex(index);
  }

  function handleDrop(event: DragEvent<HTMLLIElement>, targetIndex: number) {
    if (!canDrag) return;
    event.preventDefault();
    const raw = event.dataTransfer.getData("text/plain");
    const fromIndex = dragIndex ?? (raw ? Number.parseInt(raw, 10) : NaN);
    setDragIndex(null);
    setOverIndex(null);
    if (Number.isInteger(fromIndex) && fromIndex !== targetIndex && onMove) {
      onMove(fromIndex, targetIndex);
    }
  }

  function handleDragEnd() {
    setDragIndex(null);
    setOverIndex(null);
  }

  if (stops.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-slate-700/80 bg-slate-950/50 px-3.5 py-4 text-sm text-slate-400">
        Ajoute au moins 2 établissements depuis la recherche ou la carte pour composer ton parcours.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Route summary bar */}
      {stops.length >= 2 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-200">
            <Footprints className="size-3.5 shrink-0 text-rose-400" aria-hidden />
            {summary.mode === "unavailable" ? (
              <span className="font-bold">Distance et durée indisponibles</span>
            ) : (
              <>
                <span className="font-bold tabular-nums">
                  {summary.isPartial ? "Partiel · " : ""}
                  {formatDistance(summary.totalDistanceMeters)}
                </span>
                <span className="text-slate-500">·</span>
                <span className="font-bold tabular-nums">
                  {formatWalkingMinutes(summary.totalDurationMinutes)} de marche
                </span>
              </>
            )}
            <Badge
              variant={summary.mode === "walking" ? "upcoming" : "muted"}
              className="text-[10px]"
            >
              {summary.mode === "walking"
                ? "Piéton réel"
                : summary.isPartial
                  ? `Partiel (${summary.unavailableCount} indisponible${summary.unavailableCount > 1 ? "s" : ""})`
                  : summary.mode === "mixed"
                    ? "Mixte réel / estimé"
                    : summary.mode === "unavailable"
                      ? "Indisponible"
                      : "Estimation (vol d’oiseau)"}
            </Badge>
          </div>
          {mode === "edit" && onOptimize && stops.length >= 3 && (
            <button
              type="button"
              onClick={onOptimize}
              title="Réorganise approximativement à vol d’oiseau (la 1re étape reste fixe)"
              className="inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900 px-2 text-[11px] font-semibold text-slate-200 transition-colors hover:border-rose-500/50 hover:text-rose-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              <Sparkles className="size-3 text-rose-400" aria-hidden />
              Optimiser l’ordre
            </button>
          )}
        </div>
      )}

      {/* Chronological stops & segments */}
      <ol className="flex flex-col" aria-label="Chronologie des étapes">
        {stops.map((stop, index) => {
          const key = getVenueKey(stop);
          const isHighlighted = highlightedKey === key || highlightedKey === `stop:${stop.id}`;
          const segment = index < stops.length - 1 ? segments[index] : null;
          const isDropTarget = overIndex === index && dragIndex !== null && dragIndex !== index;

          return (
            <li
              key={stop.id}
              draggable={canDrag}
              onDragStart={(e) => handleDragStart(e, index)}
              onDragOver={(e) => handleDragOver(e, index)}
              onDrop={(e) => handleDrop(e, index)}
              onDragEnd={handleDragEnd}
              onMouseEnter={() => onHighlight?.(key)}
              onMouseLeave={() => onHighlight?.(null)}
              className="flex flex-col"
            >
              <div
                className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 transition-colors ${
                  isDropTarget
                    ? "border-rose-400 bg-rose-500/15"
                    : isHighlighted
                      ? "border-rose-500/60 bg-slate-800/80"
                      : "border-slate-800/90 bg-slate-950/60"
                } ${dragIndex === index ? "opacity-55" : ""}`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  {canDrag && (
                    <span
                      aria-hidden
                      title="Glisser pour réorganiser"
                      className="cursor-grab text-slate-500 active:cursor-grabbing"
                    >
                      <GripVertical className="size-4" />
                    </span>
                  )}
                  <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-rose-600 to-violet-700 text-xs font-bold text-white">
                    {index + 1}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{stop.name}</p>
                    {(stop.street || stop.city) && (
                      <p className="truncate text-xs text-slate-400">
                        {[stop.street, stop.city].filter(Boolean).join(", ")}
                      </p>
                    )}
                  </div>
                </div>

                {mode === "edit" && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    {onMove && (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-11 sm:size-9"
                          disabled={index === 0}
                          onClick={() => onMove(index, index - 1)}
                          aria-label={`Monter ${stop.name}`}
                        >
                          <ArrowUp size={14} aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-11 sm:size-9"
                          disabled={index === stops.length - 1}
                          onClick={() => onMove(index, index + 1)}
                          aria-label={`Descendre ${stop.name}`}
                        >
                          <ArrowDown size={14} aria-hidden />
                        </Button>
                      </>
                    )}
                    {onRemove && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-11 text-rose-300 hover:bg-rose-500/15 hover:text-rose-200 sm:size-9"
                        onClick={() => onRemove(stop)}
                        aria-label={`Retirer ${stop.name}`}
                      >
                        <Trash2 size={14} aria-hidden />
                      </Button>
                    )}
                  </div>
                )}

                {mode === "planned" && onReplace && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="min-h-11 min-w-11 shrink-0 text-slate-300 hover:text-white sm:min-h-9 sm:min-w-0"
                    disabled={busy}
                    aria-label={`Remplacer ${stop.name}`}
                    onClick={() => onReplace(stop)}
                  >
                    <RefreshCw size={13} aria-hidden />
                    <span className="hidden sm:inline">Remplacer</span>
                  </Button>
                )}
              </div>

              {/* Segment connector between stop[i] and stop[i+1] */}
              {index < stops.length - 1 && (
                <div className="ml-5 flex items-center gap-2 py-1 pl-3 border-l border-dashed border-slate-700 text-[11px] text-slate-400">
                  <Footprints className="size-3 shrink-0 text-slate-500" aria-hidden />
                  {!segment ? (
                    <span>Calcul…</span>
                  ) : segment.status === "walking" ? (
                    <span className="tabular-nums text-rose-200">
                      {formatDistance(segment.distanceMeters)} ·{" "}
                      {formatWalkingMinutes(segment.durationMinutes)}{" "}
                      <span className="text-slate-400">(piéton)</span>
                    </span>
                  ) : segment.status === "straight_line" ? (
                    <span className="tabular-nums text-amber-200/90">
                      ≈ {formatDistance(segment.distanceMeters)} ·{" "}
                      {formatWalkingMinutes(segment.durationMinutes)}{" "}
                      <span className="text-slate-400">(estimation)</span>
                    </span>
                  ) : (
                    <span className="text-slate-400">Itinéraire indisponible</span>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
