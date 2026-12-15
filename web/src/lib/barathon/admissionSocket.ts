/** A single notification socket with bounded retry and no REST heartbeat. */
export function listenForAdmissions(options: {
  url: (signal: AbortSignal) => Promise<string | null>;
  onSignal: (message?: { type?: string; barathon_id?: number }) => void;
}) {
  const scope = new AbortController();
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let connecting = false;

  function disconnect() {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    const previous = socket;
    socket = null;
    previous?.close();
  }

  function schedule() {
    if (scope.signal.aborted || document.hidden || retry !== undefined) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5));
    retry = setTimeout(() => {
      retry = undefined;
      void open();
    }, delay * (0.85 + Math.random() * 0.3));
  }

  async function open() {
    if (scope.signal.aborted || document.hidden || socket || connecting) return;
    connecting = true;
    try {
      const url = await options.url(scope.signal);
      if (scope.signal.aborted || document.hidden) return;
      if (!url) {
        options.onSignal();
        schedule();
        return;
      }
      const current = new WebSocket(url);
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
      current.onclose = () => {
        if (socket !== current) return;
        disconnect();
        options.onSignal();
        schedule();
      };
    } catch {
      schedule();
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
  void open();
  return () => {
    scope.abort();
    clearTimeout(retry);
    disconnect();
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
  };
}

export function admissionsWsUrl(apiBase: string, path: string, parameter: "ticket" | "token", value: string) {
  const url = new URL(apiBase, window.location.origin);
  url.pathname = url.pathname.replace(/\/$/, "") + path;
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.search = "";
  url.searchParams.set(parameter, value);
  return url.href;
}
