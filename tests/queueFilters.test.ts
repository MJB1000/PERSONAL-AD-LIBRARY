import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFakeR2 } from "./fakeR2";
import { GET } from "@/app/api/ads/queue/route";

function get(query: string) {
  return GET(new Request(`http://localhost/api/ads/queue?${query}`));
}

describe("vote queue filters", () => {
  let restore: () => void;

  beforeEach(() => {
    delete process.env.VIEWER_PASSWORD;
    delete process.env.AD_INSIGHTS_PATH;
    process.env.R2_ACCOUNT_ID = "test-account";
    process.env.R2_ACCESS_KEY_ID = "test-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret";
    process.env.R2_BUCKET = "test-bucket";
    const installed = installFakeR2();
    restore = () => installed.spy.mockRestore();
  });

  afterEach(() => {
    restore();
  });

  it("filters the queue, keeps the cursor on that set, and omits transcripts", async () => {
    const searched = await get("q=gordon+ramsay&limit=8");
    expect(searched.status).toBe(200);
    const first = await searched.json();
    expect(first.total).toBeGreaterThan(0);
    expect(first.ads.length).toBeLessThanOrEqual(8);
    for (const ad of first.ads) {
      expect(ad).not.toHaveProperty("transcript");
      expect(typeof ad.has_transcript).toBe("boolean");
    }

    const ids = first.ads.map((ad: { ad_id: string; has_transcript?: boolean }) => ad.ad_id);
    const flagged = new Map<string, boolean>(
      first.ads.map((ad: { ad_id: string; has_transcript?: boolean }) => [ad.ad_id, Boolean(ad.has_transcript)])
    );
    let cursor = first.nextCursor as string | null;
    let pages = 0;
    while (cursor && pages < 40) {
      const next = await get(`q=gordon+ramsay&limit=8&cursor=${encodeURIComponent(cursor)}`);
      const body = await next.json();
      expect(body.total).toBe(first.total);
      for (const ad of body.ads as { ad_id: string; has_transcript?: boolean; transcript?: string }[]) {
        expect(ids).not.toContain(ad.ad_id);
        expect(ad).not.toHaveProperty("transcript");
        ids.push(ad.ad_id);
        flagged.set(ad.ad_id, Boolean(ad.has_transcript));
      }
      cursor = body.nextCursor;
      pages += 1;
    }
    expect(ids).toHaveLength(first.total);
    expect(ids).toContain("1173331721045774");
    expect(flagged.get("1173331721045774")).toBe(true);

    const hex = await get("brand=hexclad&format=video&limit=8");
    const hexBody = await hex.json();
    expect(hexBody.total).toBeGreaterThan(0);
    expect(hexBody.ads.every((ad: { brand_slug: string; has_video: boolean }) => ad.brand_slug === "hexclad" && ad.has_video)).toBe(true);

    const hooks = await get("hook=testimonial/UGC&limit=4");
    const hookBody = await hooks.json();
    expect(hookBody.total).toBeGreaterThan(0);
    expect(hookBody.total).toBeLessThanOrEqual(132);
    expect(
      hookBody.ads.every((ad: { tags: { hook: string } | null }) => ad.tags?.hook === "testimonial/UGC")
    ).toBe(true);
    expect(hookBody.facets.hook["testimonial/UGC"]).toBe(hookBody.total);
  });
});
