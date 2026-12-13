export type StopTimerSnapshot = {
  stop_id: number;
  version: number;
  started_at_ms: number | null;
  deadline_at_ms: number | null;
  paused_at_ms: number | null;
  server_now_ms: number;
  duration_seconds: number;
};

export type StopTimerAction = 'start' | 'pause' | 'resume' | 'set_duration';

export function sampleStopTimerClock() {
  return { monoMs: performance.now(), wallMs: Date.now() };
}

type ClockSample = ReturnType<typeof sampleStopTimerClock>;

export type StopTimerSample = {
  snapshot: StopTimerSnapshot;
  received: ClockSample;
  transitEstimateMs: number;
};

export function clockIsContinuous(before: ClockSample, after: ClockSample) {
  const elapsed = after.monoMs - before.monoMs;
  return elapsed >= 0 && Math.abs(after.wallMs - before.wallMs - elapsed) < 1500;
}

export function anchorStopTimer(
  snapshot: StopTimerSnapshot | null | undefined,
  sent: ClockSample,
  received: ClockSample,
): StopTimerSample | null {
  if (!snapshot || !clockIsContinuous(sent, received)) return null;
  return { snapshot, received, transitEstimateMs: (received.monoMs - sent.monoMs) / 2 };
}

export function remainingStopSeconds(sample: StopTimerSample, monoNowMs: number) {
  const { snapshot, received, transitEstimateMs } = sample;
  if (snapshot.deadline_at_ms === null) return snapshot.duration_seconds;

  const serverNow = snapshot.paused_at_ms ??
    (snapshot.server_now_ms + transitEstimateMs + Math.max(0, monoNowMs - received.monoMs));
  return Math.max(0, Math.ceil((snapshot.deadline_at_ms - serverNow) / 1000));
}
