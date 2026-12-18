import { useEffect, useRef, useState, type FormEvent } from "react";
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

const buttonClass = "rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-100 disabled:opacity-50";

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
    <div className="relative my-3 space-y-2 border-y border-slate-700 py-3">
      <div className="flex items-center justify-between gap-2 text-sm text-slate-300">
        <span>{!snapshot ? "Chrono indisponible" : paused ? "Chrono en pause" : waiting ? "Chrono en attente" : "Temps restant"}</span>
        <span className="font-bold tabular-nums text-white">{snapshot ? time : "—"}</span>
      </div>
      {waiting && (
        <button type="button" className={buttonClass} disabled={pending || !connected} onClick={() => void update("start")}>
          Lancer le chrono
        </button>
      )}
      {canManage && snapshot && (
        <div className="flex flex-wrap gap-2">
          {!waiting && (paused || seconds > 0) && (
            <button type="button" className={buttonClass} disabled={pending || !connected} onClick={() => void update(paused ? "resume" : "pause")}>
              {paused ? "Reprendre" : "Pause"}
            </button>
          )}
          <form onSubmit={saveDuration} className="flex gap-2">
            <input aria-label="Durée en minutes" type="number" min={1} max={1440} required
              disabled={pending || !connected} value={duration} onChange={(event) => setDuration(event.target.value)}
              placeholder={String(snapshot.duration_seconds / 60)}
              className="w-24 rounded-lg bg-slate-950 px-2 text-sm text-white" />
            <button className={buttonClass} disabled={pending || !connected}>Modifier la durée</button>
          </form>
        </div>
      )}
      {error && <p role="status" className="text-sm text-amber-300">{error}</p>}
    </div>
  );
}
