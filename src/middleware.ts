import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE, isValidSession } from "@/lib/auth";

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Public: login page, auth API, the iOS Shortcut share endpoint, Next internals.
  // The daily purge authenticates itself with CRON_SECRET (no viewer cookie).
  if (
    pathname.startsWith("/login") ||
    pathname.startsWith("/api/auth") ||
    pathname === "/api/health" ||
    pathname === "/api/cron/purge-downvoted" ||
    pathname === "/api/ig-share" ||
    pathname === "/manifest.webmanifest" ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    pathname === "/robots.txt"
  ) {
    return NextResponse.next();
  }

  const password = process.env.VIEWER_PASSWORD;
  if (!password) {
    // Fail closed when unset in production; allow through in development with warning header
    if (process.env.NODE_ENV === "production") {
      return new NextResponse(
        "Viewer locked: set VIEWER_PASSWORD env var.",
        { status: 503 }
      );
    }
    return NextResponse.next();
  }

  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  if (isValidSession(cookie, password)) {
    return NextResponse.next();
  }

  const from = `${pathname}${request.nextUrl.search}`;
  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.search = "";
  loginUrl.searchParams.set("from", from);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: [
    /*
     * Protect app pages. Static files under /media and /data are still
     * gated by this matcher so private posters aren't world-readable.
     */
    "/((?!_next/static|_next/image).*)",
  ],
};
