import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_COOKIE, sessionToken } from "@/lib/auth";
import { middleware } from "@/middleware";

function run(path: string, cookie?: string) {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  return middleware(new NextRequest(`http://localhost${path}`, { headers }));
}

describe("viewer middleware", () => {
  afterEach(() => {
    delete process.env.VIEWER_PASSWORD;
  });

  it("lets the share endpoint, manifest, and icons through and still protects the viewer", () => {
    process.env.VIEWER_PASSWORD = "test-password";
    for (const path of ["/api/ig-share", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"]) {
      const allowed = run(path);
      expect(allowed.headers.get("x-middleware-next"), path).toBe("1");
      expect(allowed.headers.get("location"), path).toBeNull();
    }

    for (const path of ["/", "/api/ig/saves", "/api/ig/queue", "/api/ig/transcript", "/share-target", "/api/ig-share/extra"]) {
      const denied = run(path);
      expect(denied.status, path).toBeGreaterThanOrEqual(300);
      expect(denied.status, path).toBeLessThan(400);
      const location = new URL(denied.headers.get("location") || "");
      expect(location.pathname, path).toBe("/login");
    }

    const shareTarget = run("/share-target?url=https://www.instagram.com/reel/AbCdEf123/&text=hi");
    const from = new URL(shareTarget.headers.get("location") || "").searchParams.get("from");
    expect(from).toBe("/share-target?url=https://www.instagram.com/reel/AbCdEf123/&text=hi");

    const authed = run("/api/ig/saves", `${SESSION_COOKIE}=${sessionToken("test-password")}`);
    expect(authed.headers.get("x-middleware-next")).toBe("1");
  });
});
