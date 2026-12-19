import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { WEB_SESSION_COOKIE } from "@/lib/webSession";
import { sessionCookieHeader, webOrigin, webUpstream } from "@/lib/webUpstream";

const PATH = "/join/api/admission";
const MAX_AGE = 7 * 24 * 60 * 60;
const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

function readAttempt(value?: string): { key: string; username: string } | null {
  if (!value || value.length > 256) return null;
  try {
    const { key, username } = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    return typeof key === "string" && /^[\w-]{43}$/.test(key) &&
      typeof username === "string" && username.length >= 2 && username.length <= 30
      ? { key, username } : null;
  } catch {
    return null;
  }
}

async function readInput(request: NextRequest) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  try {
    const bytes = new Uint8Array(1024);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(new TextDecoder().decode(bytes.subarray(0, offset)));
      if (offset + value.length > bytes.length) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, offset);
      offset += value.length;
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (origin !== webOrigin() || (fetchSite !== null && fetchSite !== "same-origin")) {
    return json({ message: "Origine non autorisée." }, 403);
  }
  const input = await readInput(request);
  const code = input?.code;
  const action = input?.action;
  if (typeof code !== "string" || !/^[A-Z0-9-]{3,20}$/.test(code)) {
    return json({ message: "Code d’invitation invalide." }, 400);
  }

  // Member requests keep the member cookie; never use the guest recovery flow.
  if (["member-submit", "member-status", "member-cancel"].includes(action)) {
    const cookie = sessionCookieHeader(request.cookies.get(WEB_SESSION_COOKIE)?.value);
    const csrf = request.headers.get("x-csrf-token");
    if (!cookie || !csrf) return json({ message: "Session membre requise." }, 401);
    const memberCookieName = "pubrush_member_admission_" + createHash("sha256").update(code).digest("hex").slice(0, 24);
    const attributes = { httpOnly: true, secure: true, sameSite: "strict" as const, path: PATH };
    const resume = action === "member-status" && !input.id;
    const id = input.id ?? request.cookies.get(memberCookieName)?.value;
    if (resume && !id) return json({ attempt: false });
    if (action !== "member-submit" && (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)))
      return json({ message: "Demande invalide." }, 400);
    const submit = action === "member-submit";
    const path = submit ? "/admissions" : `/admissions/${id}${action === "member-cancel" ? "/cancel" : ""}`;
    try {
      const response = await fetch(new URL("/barathons" + path, webUpstream()), {
        method: action === "member-status" ? "GET" : "POST",
        redirect: "error", cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(7000)]),
        headers: {
          Cookie: cookie, Origin: origin, "X-CSRF-Token": csrf,
          ...(submit ? { "Content-Type": "application/json", "X-Admission-Key": randomBytes(32).toString("base64url") } : {}),
        },
        body: submit ? JSON.stringify({ join_code: code }) : undefined,
      });
      // Duplicate pending requests return an owned admission state (409).
      if (!response.ok && response.headers.get("X-Error-Code") !== "ADMISSION_ALREADY_PENDING") {
        if (resume && response.status === 404) {
          const result = json({ attempt: false });
          result.cookies.set(memberCookieName, "", { ...attributes, maxAge: 0 });
          return result;
        }
        return json({ message: "Demande indisponible." }, response.status);
      }
      const state = await response.json();
      const result = json(state, response.ok ? response.status : 200);
      if (state.status === "pending" && typeof state.id === "string" && /^[a-f0-9]{32}$/.test(state.id))
        result.cookies.set(memberCookieName, state.id, { ...attributes, maxAge: MAX_AGE });
      else result.cookies.set(memberCookieName, "", { ...attributes, maxAge: 0 });
      return result;
    } catch { return json({ message: "Service d’admission indisponible." }, 503); }
  }

  const name = "pubrush_admission_" + createHash("sha256").update(code).digest("hex").slice(0, 24);
  const cookie = request.cookies.get(name)?.value;
  const attempt = readAttempt(cookie);
  const attributes = { httpOnly: true, secure: true, sameSite: "strict" as const, path: PATH };
  if (action === "prepare") {
    const username = typeof input.username === "string" ? input.username.trim() : "";
    if (username.length < 2 || username.length > 30) return json({ message: "Pseudo invalide." }, 400);
    const response = json({ prepared: true });
    if (!attempt) {
      const value = { key: randomBytes(32).toString("base64url"), username };
      response.cookies.set(name, Buffer.from(JSON.stringify(value)).toString("base64url"), { ...attributes, maxAge: MAX_AGE });
    }
    return response;
  }
  if (action === "forget") {
    const response = json({ forgotten: true });
    response.cookies.set(name, "", { ...attributes, maxAge: 0 });
    return response;
  }
  if (!attempt) return json({ attempt: false });

  const id = input.id;
  const validId = typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
  let method = "POST";
  let path: string;
  switch (action) {
    case "status":
      path = validId ? `/admissions/${id}` : "/admissions";
      method = validId ? "GET" : "POST";
      break;
    case "cancel":
    case "web-session":
    case "ws-ticket":
      if (!validId) return json({ message: "Demande invalide." }, 400);
      path = `/admissions/${id}/${action}`;
      break;
    default:
      return json({ message: "Action inconnue." }, 400);
  }

  const upstream = webUpstream();
  const submit = path === "/admissions";
  try {
    const headers: Record<string, string> = { "X-Admission-Key": attempt.key };
    if (submit) headers["Content-Type"] = "application/json";
    if (action === "web-session") {
      headers.Origin = origin;
      const sessionCookie = sessionCookieHeader(request.cookies.get(WEB_SESSION_COOKIE)?.value);
      if (sessionCookie) headers.Cookie = sessionCookie;
    }
    const response = await fetch(new URL("/barathons" + path, upstream), {
      method,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(7000)]),
      headers,
      body: submit ? JSON.stringify({ join_code: code, username: attempt.username }) : undefined,
    });
    if (!response.ok) {
      const failure = json({ reason: response.headers.get("X-Error-Code") }, response.status);
      const retryAfter = response.headers.get("Retry-After");
      if (retryAfter) failure.headers.set("Retry-After", retryAfter);
      return failure;
    }
    const data = await response.json();
    if (action === "web-session") {
      const session = json({ user: data.user, csrf_token: data.csrf_token, expires_at: data.expires_at }, response.status);
      for (const cookie of response.headers.getSetCookie()) {
        if (cookie.startsWith(`${WEB_SESSION_COOKIE}=`)) session.headers.append("Set-Cookie", cookie);
      }
      return session;
    }
    return json(data, response.status);
  } catch {
    return json({ message: "Service d’admission indisponible." }, 503);
  }
}
