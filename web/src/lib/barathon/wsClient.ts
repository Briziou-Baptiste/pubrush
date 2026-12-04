import {
  BarathonWSMessage,
  ReconcileOutcome,
  ReconcileReason,
  WsConnectionStatus,
  isValidCoordinate,
} from "./types";

export const WS_READY_STATE_CONNECTING = 0;
export const WS_READY_STATE_OPEN = 1;
export const WS_READY_STATE_CLOSING = 2;
export const WS_READY_STATE_CLOSED = 3;

export const DEFAULT_PING_INTERVAL_MS = 15_000;
export const DEFAULT_PONG_TIMEOUT_MS = 10_000;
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

export interface BarathonWsClientOptions {
  apiBaseUrl: string;
  barathonId: number;
  token: string;
  onMessage: (message: BarathonWSMessage) => void;
  onStatusChange: (status: WsConnectionStatus) => void;
  onOpen?: () => void;
  onReconcile: (reason: ReconcileReason) => Promise<ReconcileOutcome>;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  webSocketFactory?: (url: string) => WebSocketLike;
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

export function buildBarathonWsUrl(
  apiBaseUrl: string,
  barathonId: number,
  token: string
): string {
  const trimmedBase = apiBaseUrl.replace(/\/+$/, "");
  const wsBase = trimmedBase.replace(/^http(s?):\/\//i, "ws$1://");
  return `${wsBase}/ws/barathons/${barathonId}?token=${encodeURIComponent(token)}`;
}

/**
 * Resilient browser WebSocket client for PubRush barathon rooms.
 *
 * Guarantees:
 * - Singleton socket guard (never holds two concurrent active sockets).
 * - Heartbeat PING (15s) / PONG timeout (10s) to catch silent 4G/NAT drops.
 * - Bounded exponential backoff with jitter (1s -> 15s).
 * - REST reconciliation on open, abnormal close (including 1006 pre-accept rejects),
 *   foreground resume (visibilitychange / pageshow), and network recovery (online).
 * - Permanent shutdown on 1000, 1008, terminal barathon status, or 401/403/404 revocation.
 * - Zero logging of JWT tokens or authenticated URLs.
 */
export class BarathonWsClient {
  private readonly options: BarathonWsClientOptions;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly baseReconnectMs: number;
  private readonly maxReconnectMs: number;
  private readonly randomFn: () => number;
  private readonly windowTarget: EventTargetLike | null;
  private readonly documentTarget: DocumentLike | null;
  private readonly navigatorTarget: { onLine?: boolean } | null;

  private socket: WebSocketLike | null = null;
  private generation = 0;
  private attempt = 0;
  private disposed = false;
  private permanentlyStopped = false;
  private status: WsConnectionStatus = "idle";

  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private listenersAttached = false;

  constructor(options: BarathonWsClientOptions) {
    this.options = options;
    this.pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
    this.pongTimeoutMs = options.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS;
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

  public isConnected(): boolean {
    return (
      !this.disposed &&
      !this.permanentlyStopped &&
      this.socket !== null &&
      this.socket.readyState === WS_READY_STATE_OPEN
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

  public triggerForegroundRecovery(): void {
    if (this.disposed || this.permanentlyStopped) return;
    if (this.isBrowserOffline()) {
      this.setStatus("offline");
      return;
    }
    void this.recoverConnection("foreground");
  }

  private setStatus(next: WsConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.options.onStatusChange(next);
  }

  private isBrowserOffline(): boolean {
    return this.navigatorTarget?.onLine === false;
  }

  private createWebSocket(url: string): WebSocketLike {
    if (this.options.webSocketFactory) {
      return this.options.webSocketFactory(url);
    }
    return new WebSocket(url) as unknown as WebSocketLike;
  }

  private teardownCurrentSocket(closeCode?: number, reason?: string): void {
    const prev = this.socket;
    this.socket = null;
    this.generation += 1;
    this.clearHeartbeatTimers();

    if (!prev) return;
    // Detach handlers first so late browser events from the superseded socket are ignored.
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

  private openSocket(): void {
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

    const wsUrl = buildBarathonWsUrl(
      this.options.apiBaseUrl,
      this.options.barathonId,
      this.options.token
    );

    let ws: WebSocketLike;
    try {
      ws = this.createWebSocket(wsUrl);
    } catch {
      void this.handleDisconnectAndReconcile(1006, gen);
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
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
      this.options.onOpen?.();

      void this.reconcileAndCheckTerminal("open", gen);
    };

    ws.onmessage = (event) => {
      if (gen !== this.generation || this.disposed || this.permanentlyStopped) return;
      try {
        const parsed = JSON.parse(event.data) as BarathonWSMessage;
        if (!parsed || typeof parsed.type !== "string") return;

        if (parsed.type === "PONG") {
          this.clearPongTimer();
          return;
        }

        // Any valid incoming traffic proves the connection is alive.
        this.clearPongTimer();
        this.options.onMessage(parsed);
      } catch {
        // Ignore malformed JSON frames
      }
    };

    ws.onerror = () => {
      // Browsers always emit `onclose` after `onerror` for failed connections.
      // Avoid logging raw error events that could reference the socket URL.
    };

    ws.onclose = (event) => {
      if (gen !== this.generation || this.disposed || this.permanentlyStopped) return;
      this.socket = null;
      this.clearHeartbeatTimers();
      const closeCode = typeof event?.code === "number" ? event.code : 1006;
      void this.handleDisconnectAndReconcile(closeCode, gen);
    };
  }

  private async reconcileAndCheckTerminal(
    reason: ReconcileReason,
    expectedGen: number
  ): Promise<ReconcileOutcome> {
    let outcome: ReconcileOutcome;
    try {
      outcome = await this.options.onReconcile(reason);
    } catch {
      outcome = "network_error";
    }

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

    // Only keep socket state intact if this generation is still current.
    if (expectedGen !== this.generation) {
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

    if (closeCode === 1000) {
      this.stopPermanent("closed_terminal");
      await this.options.onReconcile("close_1000").catch(() => "terminal");
      return;
    }

    if (closeCode === 1008) {
      const outcome = await this.options
        .onReconcile("close_1008")
        .catch(() => "revoked" as ReconcileOutcome);
      if (this.disposed || this.permanentlyStopped) return;
      this.stopPermanent(outcome === "terminal" ? "closed_terminal" : "revoked");
      return;
    }

    // Critical browser behavior (WEB-QUALIFICATION-001 §4.C):
    // Pre-accept rejections (401/403/barathon finished) surface as 1006 in browser WebSocket API.
    // Always reconcile via REST before deciding whether to schedule a reconnect.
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

    this.clearReconnectTimer();
    const delayMs = computeReconnectDelayMs(
      this.attempt,
      this.randomFn,
      this.baseReconnectMs,
      this.maxReconnectMs
    );
    this.attempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed || this.permanentlyStopped) return;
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

    try {
      this.socket.send(JSON.stringify({ type: "PING" }));
    } catch {
      this.forceCloseStaleSocket(gen, "Ping send failed");
      return;
    }

    if (!this.pongTimer) {
      this.pongTimer = setTimeout(() => {
        this.pongTimer = null;
        if (gen !== this.generation || this.disposed || this.permanentlyStopped) return;
        this.forceCloseStaleSocket(gen, "Heartbeat timeout");
      }, this.pongTimeoutMs);
    }
  }

  private forceCloseStaleSocket(gen: number, reason: string): void {
    if (gen !== this.generation || this.disposed || this.permanentlyStopped) return;
    this.teardownCurrentSocket(4000, reason);
    void this.handleDisconnectAndReconcile(4000, this.generation);
  }

  private async recoverConnection(reason: "foreground" | "online"): Promise<void> {
    if (this.disposed || this.permanentlyStopped) return;
    if (this.isBrowserOffline()) {
      this.setStatus("offline");
      return;
    }

    const genAtStart = this.generation;
    const outcome = await this.reconcileAndCheckTerminal(reason, genAtStart);
    if (this.disposed || this.permanentlyStopped) return;
    if (outcome === "terminal" || outcome === "revoked") return;

    if (this.isConnected()) {
      // Probe existing socket immediately to detect half-open mobile sockets fast.
      this.sendPingProbe(this.generation);
      return;
    }

    this.attempt = 0;
    this.openSocket();
  }

  private readonly handleVisibilityChange = (): void => {
    if (this.disposed || this.permanentlyStopped) return;
    if (this.documentTarget?.visibilityState === "visible") {
      void this.recoverConnection("foreground");
    }
  };

  private readonly handlePageShow = (event: Event): void => {
    if (this.disposed || this.permanentlyStopped) return;
    const persisted = (event as { persisted?: boolean })?.persisted;
    if (persisted || this.documentTarget?.visibilityState === "visible") {
      void this.recoverConnection("foreground");
    }
  };

  private readonly handleOnline = (): void => {
    if (this.disposed || this.permanentlyStopped) return;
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
    this.windowTarget?.addEventListener("pageshow", this.handlePageShow);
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
    this.windowTarget?.removeEventListener("pageshow", this.handlePageShow);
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
    this.clearHeartbeatTimers();
    this.clearReconnectTimer();
  }
}
