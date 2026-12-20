import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/downvotedAdsStore", async () => {
  const actual = await vi.importActual<typeof import("@/lib/downvotedAdsStore")>(
    "@/lib/downvotedAdsStore"
  );
  return {
    ...actual,
    purgeExpiredDownvotesSoon: () => new Promise<void>(() => {}),
    scheduleViewerPurge: () => {},
  };
});

import { loadViewerSnapshot } from "@/lib/viewerFeed";

describe("loadViewerSnapshot", () => {
  it("builds the production catalog without waiting for a purge that never ends", async () => {
    delete process.env.R2_ACCOUNT_ID;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    delete process.env.R2_BUCKET;
    const started = Date.now();
    const snapshot = await Promise.race([
      loadViewerSnapshot(),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("hung")), 2000);
      }),
    ]);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(snapshot.feed.length).toBeGreaterThan(0);
  });
});
