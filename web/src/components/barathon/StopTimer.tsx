import { useEffect, useRef, useState, type FormEvent } from "react";
import { Pause, Play, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { sessionHeaders } from "@/lib/webSession";
import { fetchJsonWithTimeout } from "@/lib/barathon/http";
import type { StopTimerAction, StopTimerSnapshot } from "@/lib/barathon/stopTimer";

type Props = {
  endpoint: string;
  userId: number;
  snapshot: StopTimerSnapshot | null;
  seconds: number;
  canManage: boolean;
  connected: boolean;
  refresh: () => Promise<unknown>;
};

export default function StopTimer({ endpoint, userId, snapshot, seconds, canManage, connected, refresh }: Props) {
  const commandState = useRef({ connected, canManage });
  commandState.current = { connected, canManage };
  const updating = useRef<AbortController | null>(null);
  useEffect(() => () => {
    updating.current?.abort();
    updating.current = null;
  }, []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duration, setDuration] = useState("");

  async function update(action: StopTimerAction, durationSeconds?: number) {
    if (!snapshot || updating.current || !commandState.current.connected || (action !== "start" && !commandState.current.canManage)) return;
    const controller = new AbortController();
    updating.current = controller;
    setPending(true);
    setError(null);
    try {
      const headers = await sessionHeaders(controller, userId);
      if (!commandState.current.connected || (action !== "start" && !commandState.current.canManage) || controller.signal.aborted) return;
      const result = await fetchJsonWithTimeout(endpoint, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action, version: snapshot.version, duration_seconds: durationSeconds }),
      }, controller, undefined, { parseSuccessBody: false });
      if (!result.ok) setError("Le chrono a changé ou l’action a été refusée.");
      else setDuration("");
    } catch {
      if (updating.current === controller) setError("Impossible de confirmer la mise à jour du chrono.");
    } finally {
      try {
        if (updating.current === controller) await refresh();
      } finally {
        if (updating.current === controller) {
          updating.current = null;
          setPending(false);
        }
      }
    }
  }

  function saveDuration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void update("set_duration", Number(duration) * 60);
  }

  const time = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  const paused = snapshot?.paused_at_ms != null;
  const waiting = snapshot?.deadline_at_ms === null;
  return (
    <div className="relative my-2.5 grid gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
      <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <Timer size={14} className={paused ? "text-amber-400" : "text-rose-400"} aria-hidden />
          {!snapshot ? "Chrono indisponible" : paused ? "Chrono en pause" : waiting ? "Chrono en attente" : "Temps restant"}
        </span>
        <span className="font-mono text-lg font-black tabular-nums text-white">{snapshot ? time : "—"}</span>
      </div>
      {waiting && (
        <Button type="button" size="sm" variant="primary" disabled={pending || !connected} onClick={() => void update("start")}>
          <Play size={13} aria-hidden /> Lancer le chrono
        </Button>
      )}
      {canManage && snapshot && (
        <div className="flex flex-wrap items-center gap-2">
          {!waiting && (paused || seconds > 0) && (
            <Button type="button" size="sm" variant="outline" disabled={pending || !connected} onClick={() => void update(paused ? "resume" : "pause")}>
              {paused ? <Play size={13} aria-hidden /> : <Pause size={13} aria-hidden />}
              {paused ? "Reprendre" : "Pause"}
            </Button>
          )}
          <form onSubmit={saveDuration} className="flex items-center gap-1.5">
            <input
              aria-label="Durée en minutes"
              type="number"
              min={1}
              max={1440}
              required
              disabled={pending || !connected}
              value={duration}
              onChange={(event) => setDuration(event.target.value)}
              placeholder={String(snapshot.duration_seconds / 60)}
              className="h-8 w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 text-xs tabular-nums text-white placeholder:text-slate-400"
            />
            <Button type="submit" size="sm" variant="ghost" disabled={pending || !connected}>
              Durée (min)
            </Button>
          </form>
        </div>
      )}
      {error && <p role="status" className="text-xs text-amber-300">{error}</p>}
    </div>
  );
}
