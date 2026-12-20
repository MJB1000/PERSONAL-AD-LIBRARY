import { describe, expect, it } from "vitest";
import {
  compareLongestRunning,
  filterAndSortAds,
  isAdSort,
  longestRunningDays,
  runningDays,
  runningLabel,
} from "@/lib/adFilters";
import { attachRunningDays, browseAds, pageSorted, toCard } from "@/lib/catalogQuery";
import type { Ad } from "@/lib/types";
import { annotateVariant, indexGroups, splitFeed, type VariantGroup } from "@/lib/variantGroups";

const NOW = Date.parse("2026-11-09T00:00:00.000Z");

function ad(partial: Partial<Ad> & Pick<Ad, "ad_id">): Ad {
  return {
    lane: "creative-swipe",
    brand_slug: partial.brand_slug ?? "darche",
    page_name: "Darche",
    page_id: "1",
    headline: null,
    body: "copy",
    description: null,
    caption: null,
    cta: null,
    cta_type: null,
    is_active: true,
    start_date: "2026-10-01T00:00:00.000Z",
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

describe("running days", () => {
  it("counts to today, or to end_date when the ad is inactive", () => {
    const span = {
      start_date: "2026-01-01T00:00:00.000Z",
      end_date: "2026-01-11T00:00:00.000Z",
    };
    expect(runningDays({ ...span, is_active: false }, NOW)).toBe(10);
    expect(runningDays({ ...span, is_active: true }, NOW)).toBe(312);
    expect(
      runningDays(
        { start_date: "2026-11-08T00:00:00.000Z", end_date: null, is_active: true },
        NOW
      )
    ).toBe(1);
    expect(
      runningDays(
        { start_date: "2026-11-09T00:00:00.000Z", end_date: null, is_active: false },
        NOW
      )
    ).toBe(0);
  });

  it("drops ads with no start date to the end", () => {
    expect(runningDays({ start_date: null, end_date: null, is_active: true }, NOW)).toBeNull();
    expect(runningDays({ start_date: "not-a-date", end_date: null, is_active: true }, NOW)).toBeNull();
    expect(
      runningDays(
        {
          start_date: "2026-02-01T00:00:00.000Z",
          end_date: "2026-01-01T00:00:00.000Z",
          is_active: false,
        },
        NOW
      )
    ).toBe(0);

    const sorted = [ad({ ad_id: "b", running_days: 3 }), ad({ ad_id: "d", running_days: 10 }), ad({ ad_id: "c", running_days: null }), ad({ ad_id: "a", running_days: 10 })];
    expect(filterAndSortAds(sorted, "longest", "all").map((item) => item.ad_id)).toEqual([
      "a",
      "d",
      "b",
      "c",
    ]);
    expect(runningLabel(1)).toBe("Running 1 day");
    expect(runningLabel(12)).toBe("Running 12 days");
    expect(runningLabel(0)).toBe("Running 0 days");
    expect(runningLabel(null)).toBeNull();
    expect(isAdSort("longest")).toBe(true);
  });

  it("uses the longest member of a variant group and keeps one card", () => {
    const group: VariantGroup = {
      id: "g-darche",
      brand_slug: "darche",
      representative_id: "feed",
      members: [
        { ad_id: "feed", width: 1080, height: 1350, label: "4:5" },
        { ad_id: "story", width: 720, height: 1280, label: "9:16" },
      ],
    };
    const index = indexGroups([group]);
    const ads = [
      ad({
        ad_id: "feed",
        start_date: "2026-01-01T00:00:00.000Z",
        end_date: "2026-01-11T00:00:00.000Z",
        is_active: false,
      }),
      ad({
        ad_id: "story",
        start_date: "2026-01-01T00:00:00.000Z",
        end_date: null,
        is_active: true,
      }),
      ad({ ad_id: "solo", start_date: "2026-08-01T00:00:00.000Z" }),
      ad({ ad_id: "blank", start_date: null }),
    ];
    const annotated = ads.map((item) =>
      annotateVariant(item, index, new Set(ads.map((row) => `${row.brand_slug}:${row.ad_id}`)))
    );
    const feed = splitFeed(ads, index, new Set()).feed;
    expect(feed.map((item) => item.ad_id).sort()).toEqual(["blank", "feed", "solo"]);
    expect(feed.find((item) => item.ad_id === "feed")?.variant_count).toBe(2);

    const stamped = attachRunningDays(feed, annotated, NOW);
    const card = stamped.find((item) => item.ad_id === "feed");
    expect(card?.variant_count).toBe(2);
    expect(card?.running_days).toBe(312);
    expect(card?.running_days).toBe(
      longestRunningDays(
        annotated.filter((item) => item.variant_group === "g-darche"),
        NOW
      )
    );
    expect(toCard(card!).extra_sizes).toBe(1);

    const sorted = filterAndSortAds(stamped, "longest", "all", "all");
    expect(sorted.map((item) => item.ad_id)).toEqual(["feed", "solo", "blank"]);
    expect(compareLongestRunning(sorted[0]!, sorted[1]!, NOW)).toBeLessThan(0);

    const browsed = browseAds(stamped, "darche", "longest", "all");
    const first = pageSorted(browsed, null, 1, "exact");
    const rest = pageSorted(browsed, first.nextCursor, 5, "exact");
    expect([...first.page, ...rest.page].map((item) => item.ad_id)).toEqual([
      "feed",
      "solo",
      "blank",
    ]);
  });
});
