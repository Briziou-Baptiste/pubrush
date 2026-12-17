import { fetchJsonWithTimeout } from "./barathon/http";

export const WEB_API = "/api";
export const WEB_SESSION_COOKIE = "__Host-pubrush_session";

export type WebUser = { id: number; username: string; email: string; is_admin: boolean; is_guest: boolean };
export type WebSession = { user: WebUser; csrf_token: string; expires_at: string };
export type RestoredWebSession = WebSession & { recheckInMs: number };
export type SocketTarget = { url: string; protocols?: string[] };

export class WebApiError extends Error {
  constructor(public status: number, public retryAfter?: number) {
    super(status === 401 ? "Ta session a expiré ou tes identifiants sont incorrects."
      : status === 403 ? "Cette action n’est pas autorisée."
      : status === 409 ? "La situation a changé. Vérifie le nouvel état."
      : status === 429 ? "Trop de tentatives. Réessaie dans un instant."
      : "Impossible d’effectuer cette action.");
  }
}

export function forgetLegacyCredentials() {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = window[name];
      for (let index = storage.length - 1; index >= 0; index--) {
        const key = storage.key(index);
        if (key && (key === "pubrush_token" || key === "admin_token" || key.startsWith("pubrush_guest_"))) {
          storage.removeItem(key);
        }
      }
    } catch { /* Storage may be blocked by the browser. */ }
  }
}

export async function readWebSession(controller = new AbortController()): Promise<RestoredWebSession | null> {
  const result = await fetchJsonWithTimeout<WebSession>(WEB_API + "/auth/session", {
    credentials: "same-origin", cache: "no-store",
  }, controller);
  if (result.status === 401) return null;
  if (!result.ok || !result.data?.user || !result.data.csrf_token) throw new WebApiError(result.status);
  const remaining = Date.parse(result.data.expires_at) - Date.parse(result.headers?.get("Date") ?? "");
  return { ...result.data, recheckInMs: remaining > 0 ? Math.max(1000, remaining) : 60_000 };
}

export async function sessionHeaders(
  controller: AbortController, expectedUserId?: number,
): Promise<Record<string, string>> {
  const session = await readWebSession(controller);
  if (!session || (expectedUserId !== undefined && session.user.id !== expectedUserId)) throw new WebApiError(401);
  return { "X-CSRF-Token": session.csrf_token };
}

export function socketUrl(path: string) {
  const url = new URL(WEB_API + path, window.location.origin);
  if (url.protocol !== "https:") throw new WebApiError(403);
  url.protocol = "wss:";
  return url;
}

export async function authenticatedSocket(
  scope: { scope: "me" } | { scope: "barathon"; barathon_id: number },
  signal: AbortSignal, expectedUserId: number,
): Promise<SocketTarget> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  try {
    const headers = await sessionHeaders(controller, expectedUserId);
    const result = await fetchJsonWithTimeout<{ ticket: string }>(WEB_API + "/auth/ws-ticket", {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(scope),
    }, controller);
    const ticket = result.data?.ticket;
    if (!result.ok || !ticket || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
      throw new WebApiError(result.status, Number(result.headers?.get("Retry-After")) || undefined);
    }
    const path = scope.scope === "me" ? "/ws/me" : `/ws/barathons/${scope.barathon_id}`;
    return { url: socketUrl(path).href, protocols: ["pubrush.v1", `ticket.${ticket}`] };
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
