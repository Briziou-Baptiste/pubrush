import { NextRequest, NextResponse } from "next/server";
import { WEB_SESSION_COOKIE, type WebSession } from "@/lib/webSession";
import { sessionCookieHeader, webOrigin, webUpstream } from "@/lib/webUpstream";

function redirect(path: string) {
  return NextResponse.redirect(new URL(path, webOrigin()), { headers: { "Cache-Control": "no-store" } });
}

export async function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === "/admin/login") return NextResponse.next();

  const cookie = sessionCookieHeader(request.cookies.get(WEB_SESSION_COOKIE)?.value);
  if (!cookie) return redirect("/admin/login");
  try {
    const response = await fetch(new URL("/auth/session", webUpstream()), {
      headers: { Cookie: cookie }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (response.status === 401) return redirect("/admin/login");
    if (response.ok) {
      const session = await response.json() as WebSession;
      if (session.user.is_admin && !session.user.is_guest) return NextResponse.next();
      return redirect(session.user.is_guest ? "/admin/login" : "/app");
    }
  } catch { /* Treat an unavailable identity check as a temporary error. */ }
  return new NextResponse("Vérification de la session indisponible.", {
    status: 503,
    headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
  });
}

export const config = { matcher: "/admin/:path*" };
