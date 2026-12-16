import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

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
  if (origin !== request.nextUrl.origin || request.headers.get("sec-fetch-site") === "cross-site") {
    return json({ message: "Origine non autorisée." }, 403);
  }
  const input = await readInput(request);
  const code = input?.code;
  const action = input?.action;
  if (typeof code !== "string" || !/^[A-Z0-9-]{3,20}$/.test(code)) {
    return json({ message: "Code d’invitation invalide." }, 400);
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
    case "session":
    case "ws-ticket":
      if (!validId) return json({ message: "Demande invalide." }, 400);
      path = `/admissions/${id}/${action}`;
      break;
    default:
      return json({ message: "Action inconnue." }, 400);
  }

  // This route only forwards the fixed admission operations. Its upstream is deployment configuration.
  const upstream = process.env.PUBRUSH_ADMISSION_API_URL || process.env.NEXT_PUBLIC_API_URL;
  if (!upstream || !/^https?:\/\//i.test(upstream)) {
    return json({ message: "Service d’admission indisponible." }, 503);
  }
  const submit = path === "/admissions";
  try {
    const response = await fetch(upstream.replace(/\/$/, "") + "/barathons" + path, {
      method,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(7000)]),
      headers: { "X-Admission-Key": attempt.key, ...(submit ? { "Content-Type": "application/json" } : {}) },
      body: submit ? JSON.stringify({ join_code: code, username: attempt.username }) : undefined,
    });
    if (!response.ok) {
      return json({ reason: response.headers.get("X-Error-Code") }, response.status);
    }
    return json(await response.json(), response.status);
  } catch {
    return json({ message: "Service d’admission indisponible." }, 503);
  }
}
