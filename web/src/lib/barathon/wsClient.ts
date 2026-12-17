import { WebApiError, type SocketTarget } from "../webSession";
import {
  BarathonWSMessage,
  ClockSample,
  MAX_CLOCK_SYNC_AGE_MS,
  MonotonicClockTracker,
  ReconcileOutcome,
  ReconcileReason,
  ServerClockCalibration,
  WsConnectionStatus,
  calibrateServerClockFromProbe,
  isSameLocationClockEpoch,
  isValidCoordinate,
} from "./types";

export const WS_READY_STATE_CONNECTING = 0;
export const WS_READY_STATE_OPEN = 1;
export const WS_READY_STATE_CLOSING = 2;
export const WS_READY_STATE_CLOSED = 3;

export const DEFAULT_PING_INTERVAL_MS = 15_000;
export const DEFAULT_PONG_TIMEOUT_MS = 10_000;
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
export const DEFAULT_RECONCILE_TIMEOUT_MS = 8_000;
export const DEFAULT_BASE_RECONNECT_MS = 1_000;
export const DEFAULT_MAX_RECONNECT_MS = 15_000;

export interface WebSocketLike {
  readyState: number;
  onopen: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface EventTargetLike {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface DocumentLike extends EventTargetLike {
  visibilityState?: string;
}

export interface ImmediateCloseInfo {
  code: number;
  isTerminal: boolean;
  isRevoked: boolean;
}

export interface WsMessageMeta {
  monoNowMs: number;
  clockSync: ServerClockCalibration | null;
  canBufferLocation: boolean;
}

export interface BarathonWsClientOptions {
  acquireTarget: (signal: AbortSignal) => Promise<SocketTarget>;
  onMessage: (message: BarathonWSMessage, meta?: WsMessageMeta) => void;
  onStatusChange: (status: WsConnectionStatus) => void;
  onOpen?: (connectionGen: number) => void;
  /** Fired synchronously on close BEFORE any async REST reconciliation. */
  onImmediateClose?: (info: ImmediateCloseInfo) => void;
  onReconcile: (
    reason: ReconcileReason,
    connectionGen: number
  ) => Promise<ReconcileOutcome>;
  clockTracker?: MonotonicClockTracker;
  onLocationReset?: (beforePaint: boolean) => void;
  onClockSync?: (calibration: ServerClockCalibration, sample: ClockSample) => void;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  reconcileTimeoutMs?: number;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  webSocketFactory?: (url: string, protocols?: string[]) => WebSocketLike;
  randomFn?: () => number;
  windowTarget?: EventTargetLike | null;
  documentTarget?: DocumentLike | null;
  navigatorTarget?: { onLine?: boolean } | null;
}

/**
 * Computes exponential backoff with +/-25% jitter, bounded within [baseMs, maxMs].
 */
export function computeReconnectDelayMs(
  attempt: number,
  randomFn: () => number = Math.random,
  baseMs = DEFAULT_BASE_RECONNECT_MS,
  maxMs = DEFAULT_MAX_RECONNECT_MS
): number {
  const safeAttempt = Math.max(0, Math.min(attempt, 10));
  const exp = Math.min(maxMs, baseMs * Math.pow(2, safeAttempt));
  const jitterFactor = 0.75 + 0.5 * Math.min(1, Math.max(0, randomFn()));
  return Math.round(Math.min(maxMs, Math.max(baseMs, exp * jitterFactor)));
}

function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallbackValue: T
): Promise<T> {
  if (timeoutMs <= 0) return promise;
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallbackValue);
      }
    }, timeoutMs);

    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallbackValue);
        }
      });
  });
}

/**
 * Resilient browser WebSocket client for PubRush barathon rooms.
 *
 * Guarantees:
 * - Immediate status drop out of "connected" on ANY close BEFORE REST awaits
 *   (ensuring zero fake "En direct" badge and immediate GPS shutdown).
 * - Singleton socket guard + bounded handshake timeout (never leaks concurrent sockets).
 * - Coalesced single-flight recovery across online / visibilitychange / pageshow,
 *   preserving an in-progress CONNECTING handshake instead of churning sockets.
 * - Heartbeat PING (15s) / PONG timeout (10s) to catch silent 4G/NAT drops.
 * - Bounded exponential backoff with jitter (1s -> 15s) and bounded REST timeouts.
 * - Permanent shutdown on 1000, 1008, terminal barathon status, or 401/403/404 revocation.
 * - No credentials or connection details are logged.
 */
export class BarathonWsClient {
  private readonly options: BarathonWsClientOptions;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly reconcileTimeoutMs: number;
  private readonly baseReconnectMs: number;
  private readonly maxReconnectMs: number;
  private readonly randomFn: () => number;
  private readonly windowTarget: EventTargetLike | null;
  private readonly documentTarget: DocumentLike | null;
  private readonly navigatorTarget: { onLine?: boolean } | null;
  private readonly clockTracker: MonotonicClockTracker;

  private socket: WebSocketLike | null = null;
  private opening: AbortController | null = null;
  private retryAfterMs = 0;
  private generation = 0;
  private attempt = 0;
  private disposed = false;
  private permanentlyStopped = false;
  private status: WsConnectionStatus = "idle";

  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private recoveryInFlight: Promise<void> | null = null;
  private listenersAttached = false;
  private pingSeq = 0;
  private pendingProbe: { id: number; sentAtMonoMs: number } | null = null;
  private clockSync: ServerClockCalibration | null = null;
  private gpsSuspended = false;
  private lastSeenDiscontinuityCount = 0;

  constructor(options: BarathonWsClientOptions) {
    this.options = options;
    this.pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
    this.pongTimeoutMs = options.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS;
    this.handshakeTimeoutMs =
      options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.reconcileTimeoutMs =
      options.reconcileTimeoutMs ?? DEFAULT_RECONCILE_TIMEOUT_MS;
    this.baseReconnectMs = options.baseReconnectMs ?? DEFAULT_BASE_RECONNECT_MS;
    this.maxReconnectMs = options.maxReconnectMs ?? DEFAULT_MAX_RECONNECT_MS;
    this.randomFn = options.randomFn ?? Math.random;

    this.windowTarget =
      options.windowTarget !== undefined
        ? options.windowTarget
        : typeof window !== "undefined"
        ? window
        : null;
    this.documentTarget =
      options.documentTarget !== undefined
        ? options.documentTarget
        : typeof document !== "undefined"
        ? document
        : null;
    this.navigatorTarget =
      options.navigatorTarget !== undefined
        ? options.navigatorTarget
        : typeof navigator !== "undefined"
        ? navigator
        : null;
    this.clockTracker = options.clockTracker ?? new MonotonicClockTracker();
    this.lastSeenDiscontinuityCount = this.clockTracker.getDiscontinuityCount();
  }

  public start(): void {
    if (this.disposed || this.permanentlyStopped) return;
    this.attachLifecycleListeners();

    if (this.isBrowserOffline()) {
      this.setStatus("offline");
      return;
    }

    this.openSocket();
  }

  public getStatus(): WsConnectionStatus {
    return this.status;
  }

  public getConnectionGeneration(): number {
    return this.generation;
  }

  public isConnected(): boolean {
    return (
      !this.disposed &&
      !this.permanentlyStopped &&
      this.socket !== null &&
      this.socket.readyState === WS_READY_STATE_OPEN
    );
  }

  public isConnecting(): boolean {
    return (
      !this.disposed &&
      !this.permanentlyStopped &&
      (this.opening !== null || this.socket?.readyState === WS_READY_STATE_CONNECTING)
    );
  }

  public sendLocation(latitude: number, longitude: number): boolean {
    if (!this.isConnected()) return false;
    if (!isValidCoordinate(latitude, longitude)) return false;
    try {
      this.socket!.send(
        JSON.stringify({
          type: "UPDATE_LOCATION",
          latitude,
          longitude,
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  public stopPermanent(targetStatus: "closed_terminal" | "revoked"): void {
    this.permanentlyStopped = true;
    this.clearAllTimers();
    this.detachLifecycleListeners();
    this.teardownCurrentSocket(1000, "Client stopped");
    this.setStatus(targetStatus);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.permanentlyStopped = true;
    this.clearAllTimers();
    this.detachLifecycleListeners();
    this.teardownCurrentSocket(1000, "Client disposed");
  }

  public triggerForegroundRecovery(): Promise<void> {
    if (this.disposed || this.permanentlyStopped) return Promise.resolve();
    this.refreshLocationClock();
    return this.recoverConnection("foreground");
  }

  public recalibrateOnClockChange(): void {
    if (this.isConnected() && !this.isGpsSuspended()) {
      this.sendPingProbe(this.generation);
    }
  }

  private sampleClock(): ClockSample {
    const sample = this.clockTracker.sample();
    const count = this.clockTracker.getDiscontinuityCount();
    const clockDiscontinuity = count !== this.lastSeenDiscontinuityCount;
    this.lastSeenDiscontinuityCount = count;
    if (!sample.reliable || clockDiscontinuity) this.resetLocationClock();
    return { ...sample, clockDiscontinuity };
  }

  private resetLocationClock(beforePaint = false): void {
    this.clockSync = null;
    this.pendingProbe = null;
    if (!this.disposed) this.options.onLocationReset?.(beforePaint);
  }

  private isGpsSuspended(): boolean {
    return this.gpsSuspended || this.documentTarget?.visibilityState === "hidden";
  }

  private refreshLocationClock(): void {
    this.resetLocationClock(true);
    if (this.isConnected() && !this.isGpsSuspended()) {
      this.sendPingProbe(this.generation);
    }
  }

  private getValidClockSync(monoNowMs: number): ServerClockCalibration | null {
    if (!this.clockSync) return null;
    const elapsed = monoNowMs - this.clockSync.pongReceivedMonoMs;
    return elapsed >= 0 && elapsed <= MAX_CLOCK_SYNC_AGE_MS ? this.clockSync : null;
  }

  private setStatus(next: WsConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.options.onStatusChange(next);
  }

  private isBrowserOffline(): boolean {
    return this.navigatorTarget?.onLine === false;
  }

  private createWebSocket({ url, protocols }: SocketTarget): WebSocketLike {
    if (this.options.webSocketFactory) {
      return this.options.webSocketFactory(url, protocols);
    }
    return new WebSocket(url, protocols) as unknown as WebSocketLike;
  }

  private teardownCurrentSocket(closeCode?: number, reason?: string): void {
    this.opening?.abort();
    this.opening = null;
    const prev = this.socket;
    this.socket = null;
    this.generation += 1;
    this.clearHandshakeTimer();
    this.clearHeartbeatTimers();
    this.resetLocationClock();

    if (!prev) return;
    prev.onopen = null;
    prev.onmessage = null;
    prev.onerror = null;
    prev.onclose = null;
    try {
      if (
        prev.readyState === WS_READY_STATE_CONNECTING ||
        prev.readyState === WS_READY_STATE_OPEN
      ) {
        prev.close(closeCode, reason);
      }
    } catch {
      // Ignore close errors on already closing sockets
    }
  }

  private async openSocket(): Promise<void> {
    if (this.disposed || this.permanentlyStopped) return;
    this.clearReconnectTimer();

    if (this.isBrowserOffline()) {
      this.teardownCurrentSocket();
      this.setStatus("offline");
      return;
    }

    // Singleton guard: always close & detach any previous socket before opening a new one.
    this.teardownCurrentSocket(1000, "Superseded");
    const gen = this.generation;
    this.setStatus(this.attempt === 0 ? "connecting" : "reconnecting");

    const opening = new AbortController();
    this.opening = opening;
    let ws: WebSocketLike;
    try {
      const target = await this.options.acquireTarget(opening.signal);
      if (opening.signal.aborted || gen !== this.generation) return;
      ws = this.createWebSocket(target);
    } catch (failure) {
      if (gen !== this.generation) return;
      if (this.opening === opening) this.opening = null;
      if (failure instanceof WebApiError) this.retryAfterMs = (failure.retryAfter ?? 0) * 1000;
      void this.handleDisconnectAndReconcile(failure instanceof WebApiError && failure.status === 401 ? 1008 : 1006, gen);
      return;
    } finally {
      if (this.opening === opening) this.opening = null;
    }

    this.socket = ws;

    // Bound handshake duration so a hanging TCP/TLS/upgrade never stalls reconnection forever.
    this.clearHandshakeTimer();
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (gen !== this.generation || this.disposed || this.permanentlyStopped) return;
      if (this.socket === ws && ws.readyState === WS_READY_STATE_CONNECTING) {
        this.forceCloseStaleSocket(gen, 4002, "Handshake timeout");
      }
    }, this.handshakeTimeoutMs);

    ws.onopen = () => {
      this.clearHandshakeTimer();
      if (gen !== this.generation || this.disposed || this.permanentlyStopped) {
        try {
          ws.close(1000, "Stale socket");
        } catch {
          // Ignore
        }
        return;
      }

      this.attempt = 0;
      this.setStatus("connected");
      this.startHeartbeat(gen);
      this.options.onOpen?.(gen);
      this.sendPingProbe(gen);

      void this.reconcileAndCheckTerminal("open", gen);
    };

    ws.onmessage = (event) => {
      if (gen !== this.generation || this.disposed || this.permanentlyStopped) return;
      try {
        const parsed = JSON.parse(event.data) as BarathonWSMessage;
        if (!parsed || typeof parsed.type !== "string") return;

        const sample = this.sampleClock();

        this.clearPongTimer();
        const canUseClock = sample.reliable && !this.isGpsSuspended();
        if (canUseClock && sample.clockDiscontinuity) this.sendPingProbe(gen);

        if (parsed.type === "PONG") {
          const probe = this.pendingProbe;
          if (canUseClock && probe && parsed.ping_id === probe.id) {
            this.pendingProbe = null;
            const calibration = calibrateServerClockFromProbe(
              probe.sentAtMonoMs,
              sample.monoMs,
              parsed.server_mono_ms
            );
            if (!calibration) {
              this.resetLocationClock();
            } else if (this.clockSync && !isSameLocationClockEpoch(this.clockSync, calibration)) {
              this.resetLocationClock(true);
              this.sendPingProbe(gen);
            } else {
              this.clockSync = calibration;
              this.options.onClockSync?.(calibration, sample);
            }
          }
          return;
        }

        this.options.onMessage(parsed, {
          monoNowMs: sample.monoMs,
          clockSync: canUseClock ? this.getValidClockSync(sample.monoMs) : null,
          canBufferLocation: canUseClock && this.pendingProbe !== null,
        });
      } catch {
        // Ignore malformed JSON frames
      }
    };

    ws.onerror = () => {
      // Browsers always emit `onclose` after `onerror` for failed connections.
      // Never log raw error events that could contain the authenticated socket URL.
    };

    ws.onclose = (event) => {
      if (gen !== this.generation || this.disposed || this.permanentlyStopped) return;
      this.socket = null;
      this.clearHandshakeTimer();
      this.clearHeartbeatTimers();
      this.resetLocationClock();
      const closeCode = typeof event?.code === "number" ? event.code : 1006;
      void this.handleDisconnectAndReconcile(closeCode, gen);
    };
  }

  private async runBoundedReconcile(
    reason: ReconcileReason,
    gen: number
  ): Promise<ReconcileOutcome> {
    return raceWithTimeout(
      Promise.resolve().then(() => this.options.onReconcile(reason, gen)),
      this.reconcileTimeoutMs,
      "network_error" as ReconcileOutcome
    );
  }

  private async reconcileAndCheckTerminal(
    reason: ReconcileReason,
    expectedGen: number
  ): Promise<ReconcileOutcome> {
    const outcome = await this.runBoundedReconcile(reason, expectedGen);

    if (this.disposed || this.permanentlyStopped) {
      return outcome;
    }

    if (outcome === "terminal") {
      this.stopPermanent("closed_terminal");
      return outcome;
    }

    if (outcome === "revoked") {
      this.stopPermanent("revoked");
      return outcome;
    }

    return outcome;
  }

  private async handleDisconnectAndReconcile(
    closeCode: number,
    expectedGen: number
  ): Promise<void> {
    if (this.disposed || this.permanentlyStopped || expectedGen !== this.generation) {
      return;
    }

    // 1. Clean terminal closure (1000): lock terminal IMMEDIATELY before REST.
    // Even if REST fails or times out, GPS stays stopped and no reconnect occurs.
    if (closeCode === 1000) {
      this.stopPermanent("closed_terminal");
      this.options.onImmediateClose?.({
        code: 1000,
        isTerminal: true,
        isRevoked: false,
      });
      await this.runBoundedReconcile("close_1000", expectedGen);
      return;
    }

    // 2. Policy violation / revocation / rejected room (1008):
    // Immediately stop permanently, cut GPS, drop "En direct", and clear session BEFORE REST.
    // Bounded REST only refines whether the barathon was actually closed ("terminal").
    if (closeCode === 1008) {
      this.stopPermanent("revoked");
      this.options.onImmediateClose?.({
        code: 1008,
        isTerminal: false,
        isRevoked: true,
      });
      const outcome = await this.runBoundedReconcile("close_1008", expectedGen);
      if (!this.disposed && outcome === "terminal") {
        this.setStatus("closed_terminal");
      }
      return;
    }

    // 3. Abnormal close / 1006 (network drop OR pre-accept HTTP 403 rejection):
    // IMMEDIATELY leave "connected" so GPS stops and UI drops "En direct" before awaiting REST.
    this.options.onImmediateClose?.({
      code: closeCode,
      isTerminal: false,
      isRevoked: false,
    });

    if (this.isBrowserOffline()) {
      this.setStatus("offline");
      return;
    }

    this.setStatus("reconnecting");
    const outcome = await this.reconcileAndCheckTerminal("abnormal_close", expectedGen);

    if (this.disposed || this.permanentlyStopped || expectedGen !== this.generation) {
      return;
    }

    if (outcome === "network_error" && this.isBrowserOffline()) {
      this.setStatus("offline");
      return;
    }

    if (outcome === "network_error") {
      this.setStatus("offline");
    }

    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.permanentlyStopped) return;
    if (this.isBrowserOffline()) {
      this.setStatus("offline");
      return;
    }
    if (this.isConnecting() || this.isConnected()) {
      return;
    }

    this.clearReconnectTimer();
    const delayMs = Math.max(this.retryAfterMs, computeReconnectDelayMs(
      this.attempt,
      this.randomFn,
      this.baseReconnectMs,
      this.maxReconnectMs
    ));
    this.retryAfterMs = 0;
    this.attempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed || this.permanentlyStopped) return;
      if (this.isConnecting() || this.isConnected()) return;
      this.openSocket();
    }, delayMs);
  }

  private startHeartbeat(gen: number): void {
    this.clearHeartbeatTimers();
    this.pingTimer = setInterval(() => {
      if (gen !== this.generation || this.disposed || this.permanentlyStopped) {
        this.clearHeartbeatTimers();
        return;
      }
      this.sendPingProbe(gen);
    }, this.pingIntervalMs);
  }

  private sendPingProbe(gen: number): void {
    if (
      gen !== this.generation ||
      !this.socket ||
      this.socket.readyState !== WS_READY_STATE_OPEN
    ) {
      return;
    }

    const sample = this.sampleClock();

    try {
      if (sample.reliable && !this.isGpsSuspended()) {
        const pingId = ++this.pingSeq;
        this.pendingProbe = { id: pingId, sentAtMonoMs: sample.monoMs };
        this.socket.send(JSON.stringify({ type: "PING", ping_id: pingId }));
      } else {
        this.socket.send(JSON.stringify({ type: "PING" }));
      }
    } catch {
      this.forceCloseStaleSocket(gen, 4000, "Ping send failed");
      return;
    }

    if (!this.pongTimer) {
      this.pongTimer = setTimeout(() => {
        this.pongTimer = null;
        if (gen !== this.generation || this.disposed || this.permanentlyStopped) return;
        this.forceCloseStaleSocket(gen, 4000, "Heartbeat timeout");
      }, this.pongTimeoutMs);
    }
  }

  private forceCloseStaleSocket(
    gen: number,
    closeCode: number,
    reason: string
  ): void {
    if (gen !== this.generation || this.disposed || this.permanentlyStopped) return;
    this.teardownCurrentSocket(closeCode, reason);
    void this.handleDisconnectAndReconcile(closeCode, this.generation);
  }

  /**
   * Single-flight coalesced recovery shared by online, visibilitychange, and pageshow.
   * Preserves an already-in-progress CONNECTING handshake instead of churning sockets.
   */
  private recoverConnection(reason: "foreground" | "online"): Promise<void> {
    if (this.disposed || this.permanentlyStopped) return Promise.resolve();
    if (this.isBrowserOffline()) {
      this.setStatus("offline");
      return Promise.resolve();
    }

    if (this.recoveryInFlight) {
      return this.recoveryInFlight;
    }

    const genAtStart = this.generation;
    const run = (async () => {
      const outcome = await this.reconcileAndCheckTerminal(reason, genAtStart);
      if (this.disposed || this.permanentlyStopped) return;
      if (outcome === "terminal" || outcome === "revoked") return;

      if (this.isConnected()) return;

      // Preserve an in-progress CONNECTING handshake (protected by handshakeTimeoutMs).
      if (this.isConnecting()) {
        return;
      }

      this.attempt = 0;
      this.openSocket();
    })().finally(() => {
      if (this.recoveryInFlight === run) {
        this.recoveryInFlight = null;
      }
    });

    this.recoveryInFlight = run;
    return run;
  }

  private readonly handleGpsSuspend = (): void => {
    this.gpsSuspended = true;
    this.resetLocationClock(true);
  };

  private readonly handleGpsResume = (): void => {
    if (this.disposed || this.permanentlyStopped || this.documentTarget?.visibilityState === "hidden") return;
    this.gpsSuspended = false;
    void this.triggerForegroundRecovery();
  };

  private readonly handleVisibilityChange = (): void => {
    if (this.documentTarget?.visibilityState === "hidden") {
      this.handleGpsSuspend();
    } else {
      this.handleGpsResume();
    }
  };

  private readonly handleOnline = (): void => {
    if (this.disposed || this.permanentlyStopped) return;
    this.refreshLocationClock();
    void this.recoverConnection("online");
  };

  private readonly handleOffline = (): void => {
    if (this.disposed || this.permanentlyStopped) return;
    this.clearAllTimers();
    this.teardownCurrentSocket(4001, "Browser offline");
    this.setStatus("offline");
  };

  private attachLifecycleListeners(): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;

    this.documentTarget?.addEventListener(
      "visibilitychange",
      this.handleVisibilityChange
    );
    this.windowTarget?.addEventListener("online", this.handleOnline);
    this.windowTarget?.addEventListener("offline", this.handleOffline);
    this.windowTarget?.addEventListener("pagehide", this.handleGpsSuspend);
    this.windowTarget?.addEventListener("pageshow", this.handleGpsResume);
    this.documentTarget?.addEventListener("freeze", this.handleGpsSuspend);
    this.documentTarget?.addEventListener("resume", this.handleGpsResume);
  }

  private detachLifecycleListeners(): void {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;

    this.documentTarget?.removeEventListener(
      "visibilitychange",
      this.handleVisibilityChange
    );
    this.windowTarget?.removeEventListener("online", this.handleOnline);
    this.windowTarget?.removeEventListener("offline", this.handleOffline);
    this.windowTarget?.removeEventListener("pagehide", this.handleGpsSuspend);
    this.windowTarget?.removeEventListener("pageshow", this.handleGpsResume);
    this.documentTarget?.removeEventListener("freeze", this.handleGpsSuspend);
    this.documentTarget?.removeEventListener("resume", this.handleGpsResume);
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private clearPongTimer(): void {
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearHeartbeatTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.clearPongTimer();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearHandshakeTimer();
    this.clearHeartbeatTimers();
    this.clearReconnectTimer();
  }
}
