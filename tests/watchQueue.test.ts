import { describe, expect, it } from "vitest";
import type { Ad } from "@/lib/types";
import { buildWatchQueue, parseWatchParams, watchHref } from "@/lib/watchQueue";

function ad(partial: Partial<Ad> & Pick<Ad, "ad_id" | "brand_slug">): Ad {
  return {
    lane: "creative-swipe",
    page_name: partial.brand_slug,
    page_id: "1",
    headline: null,
    body: "copy",
    description: null,
    caption: null,
    cta: null,
    cta_type: null,
    is_active: true,
    start_date: "2026-10-07T00:00:00.000Z",
    end_date: null,
    ads_library_link: "https://example.com",
    link_url: null,
    display_format: "VIDEO",
    posters: [],
    has_video: true,
    videos: [],
    ...partial,
  };
}

describe("watch queue", () => {
  const ads = [
    ad({ ad_id: "1", brand_slug: "nobiggie", page_name: "No Biggie" }),
    ad({ ad_id: "2", brand_slug: "fxd", page_name: "FXD" }),
    ad({ ad_id: "3", brand_slug: "nobiggie", page_name: "No Biggie", start_date: "2020-01-01T00:00:00.000Z", is_active: false, end_date: "2020-01-02T00:00:00.000Z" }),
  ];

  it("defaults to unvoted ads inside the current filters", () => {
    const queue = buildWatchQueue(ads, {
      sort: "recent",
      type: "all",
      window: "14d",
      brandSlug: "nobiggie",
      votes: { "nobiggie:1": "up" },
      hidden: new Set(),
      mode: "unvoted",
    });
    expect(queue.map((entry) => entry.ad_id)).toEqual([]);
  });

  it("can show upvoted or every ad, and skips hidden ones", () => {
    const up = buildWatchQueue(ads, {
      sort: "recent",
      type: "all",
      window: "all",
      brandSlug: null,
      votes: { "nobiggie:1": "up" },
      hidden: new Set(["fxd:2"]),
      mode: "upvoted",
    });
    expect(up.map((entry) => entry.ad_id)).toEqual(["1"]);

    const all = buildWatchQueue(ads, {
      sort: "brand",
      type: "all",
      window: "all",
      brandSlug: null,
      votes: {},
      hidden: new Set(["fxd:2"]),
      mode: "all",
    });
    expect(all.map((entry) => entry.ad_id)).toEqual(["1", "3"]);
  });

  it("builds a deep link from the current filters", () => {
    expect(
      watchHref({ sort: "oldest", type: "VIDEO", window: "14d", brand: "fxd" })
    ).toBe("/ads/creative-swipe/watch?brand=fxd&window=14d&sort=oldest&type=VIDEO&queue=unvoted");
    expect(parseWatchParams({ brand: "all", queue: "upvoted", window: "all" })).toMatchObject({
      brand: null,
      hasBrandParam: true,
      queue: "upvoted",
      window: "all",
      sort: null,
    });
    expect(parseWatchParams({ brand: "../nope" }).brand).toBeNull();
  });
});
