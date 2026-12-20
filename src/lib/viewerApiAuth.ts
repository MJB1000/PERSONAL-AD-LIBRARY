import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { isValidSession, SESSION_COOKIE } from "./auth";

function locked() {
  return NextResponse.json(
    { error: "Viewer locked: set VIEWER_PASSWORD env var." },
    { status: 503 }
  );
}

/**
 * Same gate as /api/media and /api/ads/remove.
 * Production without a password is locked. Development without a password
 * stays open so local browsing still works.
 */
export async function authorizeViewer(): Promise<NextResponse | null> {
  const password = process.env.VIEWER_PASSWORD;
  if (!password) {
    if (process.env.NODE_ENV === "production") return locked();
    return null;
  }
  const jar = await cookies();
  if (!isValidSession(jar.get(SESSION_COOKIE)?.value, password)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
