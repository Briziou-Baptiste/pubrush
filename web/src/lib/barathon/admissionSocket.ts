import { WebApiError, type SocketTarget } from "../webSession";

/** A single notification socket with bounded retry and no REST heartbeat. */
export function listenForAdmissions(options: {
  target: (signal: AbortSignal) => Promise<SocketTarget | null>;
  onSessionLost?: () => void;
  onSignal: (message?: { type?: string; barathon_id?: number }) => void;
}) {
  const scope = new AbortController();
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let connecting = false;
  let stopped = false;

  function disconnect() {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    const previous = socket;
    socket = null;
    if (!previous) return;
    previous.onmessage = null;
    previous.onclose = null;
    previous.onerror = () => {};
    if (previous.readyState === WebSocket.CONNECTING) {
      // Defer close until handshake opens so browsers do not emit a spurious
      // "WebSocket is closed before the connection is established" console error.
      previous.onopen = () => {
        try { previous.close(1000); } catch { /* Already closed. */ }
      };
      return;
    }
    previous.onopen = null;
    if (previous.readyState === WebSocket.OPEN) {
      try { previous.close(1000); } catch { /* Already closed. */ }
    }
  }

  function schedule(retryAfter?: number) {
    if (scope.signal.aborted || stopped || document.hidden || retry !== undefined) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5));
    retry = setTimeout(() => {
      retry = undefined;
      void open();
    }, Math.max((retryAfter ?? 0) * 1000, delay * (0.85 + Math.random() * 0.3)));
  }

  async function open() {
    if (scope.signal.aborted || stopped || document.hidden || socket || connecting) return;
    connecting = true;
    try {
      const target = await options.target(scope.signal);
      if (scope.signal.aborted || document.hidden) return;
      if (!target) {
        options.onSignal();
        schedule();
        return;
      }
      const current = new WebSocket(target.url, target.protocols);
      socket = current;
      deadline = setTimeout(() => current.close(), 10_000);
      current.onopen = () => {
        if (socket !== current) return;
        clearTimeout(deadline);
        failures = 0;
        options.onSignal();
        heartbeat = setInterval(() => {
          if (socket !== current || current.readyState !== WebSocket.OPEN) return;
          current.send('{"type":"PING"}');
          deadline = setTimeout(() => current.close(), 10_000);
        }, 15_000);
      };
      current.onmessage = ({ data }) => {
        if (socket !== current) return;
        try {
          const message = JSON.parse(data);
          if (message?.type === "PONG") clearTimeout(deadline);
          else options.onSignal(message);
        } catch { /* Ignore an invalid frame. */ }
      };
      current.onerror = () => {
        // Browsers always emit `onclose` after `onerror`; never log raw error events.
      };
      current.onclose = ({ code }) => {
        if (socket !== current) return;
        disconnect();
        if (code === 1008 && options.onSessionLost) {
          stopped = true;
          options.onSessionLost();
          return;
        }
        options.onSignal();
        schedule();
      };
    } catch (failure) {
      if (failure instanceof WebApiError && failure.status === 401 && options.onSessionLost) {
        if (!scope.signal.aborted) {
          stopped = true;
          options.onSessionLost();
        }
      } else {
        schedule(failure instanceof WebApiError ? failure.retryAfter : undefined);
      }
    } finally {
      connecting = false;
    }
  }

  function resume() {
    if (document.hidden) {
      clearTimeout(retry);
      retry = undefined;
      disconnect();
      return;
    }
    options.onSignal();
    void open();
  }

  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  window.addEventListener("focus", resume);
  void open();
  return () => {
    scope.abort();
    clearTimeout(retry);
    disconnect();
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
    window.removeEventListener("focus", resume);
  };
}
