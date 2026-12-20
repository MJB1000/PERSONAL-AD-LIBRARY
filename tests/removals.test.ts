import { describe, expect, it } from "vitest";
import {
  blobKeysForAd,
  filterRemovedAds,
  isSafeAdKey,
  mediaPublicPathToBlobKey,
  parseRemovedAdsFile,
  serializeRemovedAdsFile,
  withRemoval,
} from "@/lib/removals";

describe("removal denylist helpers", () => {
  it("rejects path-like ad keys", () => {
    expect(isSafeAdKey("nobiggie", "2132257457677256")).toBe(true);
    expect(isSafeAdKey("../nobiggie", "1")).toBe(false);
    expect(isSafeAdKey("nobiggie", "a/b")).toBe(false);
    expect(isSafeAdKey("nobiggie", "")).toBe(false);
  });

  it("maps catalog media paths to R2 keys and drops escapes", () => {
    expect(mediaPublicPathToBlobKey("media/nobiggie/123/poster.jpg")).toBe(
      "nobiggie/123/poster.jpg"
    );
    expect(mediaPublicPathToBlobKey("/media/nobiggie/123/video.mp4")).toBe(
      "nobiggie/123/video.mp4"
    );
    expect(mediaPublicPathToBlobKey("media/nobiggie/../secret")).toBeNull();
    expect(
      blobKeysForAd({
        brand_slug: "nobiggie",
        ad_id: "123",
        posters: ["media/nobiggie/123/poster.jpg", "media/other/123/poster.jpg"],
        videos: ["media/nobiggie/123/video.mp4"],
      })
    ).toEqual(["nobiggie/123/poster.jpg", "nobiggie/123/video.mp4"]);
  });

  it("parses, dedupes, and filters removed ads", () => {
    const raw = serializeRemovedAdsFile([
      {
        brand_slug: "nobiggie",
        ad_id: "1",
        removed_at: "2026-10-01T00:00:00.000Z",
      },
    ]);
    const parsed = parseRemovedAdsFile(raw);
    expect(parsed).toHaveLength(1);
    const again = withRemoval(parsed ?? [], "nobiggie", "1");
    expect(again.already).toBe(true);
    const added = withRemoval(parsed ?? [], "becks-broth", "2", new Date("2026-10-02T00:00:00.000Z"));
    expect(added.already).toBe(false);
    expect(added.removed.map((entry) => entry.ad_id)).toEqual(["1", "2"]);

    const ads = [
      { brand_slug: "nobiggie", ad_id: "1" },
      { brand_slug: "becks-broth", ad_id: "2" },
      { brand_slug: "fxd", ad_id: "3" },
    ];
    expect(filterRemovedAds(ads, added.removed).map((ad) => ad.ad_id)).toEqual(["3"]);
    expect(parseRemovedAdsFile("not-json")).toBeNull();
    expect(parseRemovedAdsFile('{"removed":"nope"}')).toBeNull();
  });
});
