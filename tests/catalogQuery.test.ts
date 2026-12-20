import { describe, expect, it } from "vitest";
import type { Ad } from "@/lib/types";
import {
  buildVoteQueue,
  compareNewest,
  isVoteCaughtUp,
  pageSorted,
  pageVoteQueue,
  toCard,
} from "@/lib/catalogQuery";

function ad(partial: Partial<Ad> & Pick<Ad, "ad_id" | "brand_slug" | "start_date">): Ad {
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
    end_date: null,
    ads_library_link: "https://example.com",
    link_url: null,
    display_format: "VIDEO",
    posters: [`media/${partial.brand_slug}/${partial.ad_id}/poster.jpg`],
    has_video: true,
    videos: [],
    ...partial,
  };
}

describe("vote queue pages", () => {
  const ads = [
    ad({ ad_id: "a", brand_slug: "fxd", start_date: "2026-10-01T00:00:00.000Z" }),
    ad({ ad_id: "b", brand_slug: "nobiggie", start_date: "2026-10-03T00:00:00.000Z" }),
    ad({ ad_id: "c", brand_slug: "fxd", start_date: "2026-10-02T00:00:00.000Z" }),
  ];

  it("is newest first and skips likes, with an optional brand", () => {
    expect(buildVoteQueue(ads, null, new Set()).map((item) => item.ad_id)).toEqual(["c", "a", "b"]);
    const queue = buildVoteQueue(ads, null, new Set(["nobiggie:b"]));
    expect(queue.map((item) => item.ad_id)).toEqual(["c", "a"]);
    const brand = buildVoteQueue(ads, "fxd", new Set());
    expect(brand.map((item) => item.ad_id)).toEqual(["c", "a"]);
  });

  it("surfaces a newly appended brand before older brands, including old start dates", () => {
    const catalog = [
      ad({ ad_id: "ridge", brand_slug: "ridge", start_date: "2026-10-10T00:00:00.000Z" }),
      ad({ ad_id: "memo-new", brand_slug: "memobottle", start_date: "2026-10-09T00:00:00.000Z" }),
      ad({ ad_id: "memo-old", brand_slug: "memobottle", start_date: "2020-01-01T00:00:00.000Z" }),
    ];
    const queue = buildVoteQueue(catalog, null, new Set());
    expect(queue.map((item) => item.ad_id)).toEqual(["memo-new", "memo-old", "ridge"]);
    const likedTail = buildVoteQueue(catalog, null, new Set(["memobottle:memo-new"]));
    expect(likedTail.map((item) => item.ad_id)).toEqual(["memo-old", "ridge"]);
  });

  it("lets an explicit capture date outrank catalog position", () => {
    const catalog = [
      {
        ...ad({
          ad_id: "cap",
          brand_slug: "captured",
          start_date: "2020-01-01T00:00:00.000Z",
        }),
        captured_at: "2026-10-11T12:00:00.000Z",
      },
      ad({ ad_id: "tail", brand_slug: "later-file", start_date: "2026-10-10T00:00:00.000Z" }),
    ];
    expect(buildVoteQueue(catalog, null, new Set()).map((item) => item.ad_id)).toEqual([
      "cap",
      "tail",
    ]);
  });

  it("pages a few ads and continues after a cursor that was just voted off", () => {
    const queue = buildVoteQueue(ads, null, new Set());
    const first = pageVoteQueue(queue, null, 1);
    expect(first.page.map((item) => item.ad_id)).toEqual(["c"]);
    expect(first.nextCursor).toBeTruthy();
    const rest = pageVoteQueue(queue, first.nextCursor, 2);
    expect(rest.page.map((item) => item.ad_id)).toEqual(["a", "b"]);

    const withoutCurrent = buildVoteQueue(ads, null, new Set(["fxd:c"]));
    const continued = pageVoteQueue(withoutCurrent, first.nextCursor, 2);
    expect(continued.page.map((item) => item.ad_id)).toEqual(["a", "b"]);
    expect(JSON.stringify(toCard(queue[0])).length).toBeLessThan(400);
  });

  it("keeps browse paging in start-date order", () => {
    const sorted = [...ads].sort(compareNewest);
    const first = pageSorted(sorted, null, 1, "newest");
    expect(first.page.map((item) => item.ad_id)).toEqual(["b"]);
    const rest = pageSorted(sorted, first.nextCursor, 2, "newest");
    expect(rest.page.map((item) => item.ad_id)).toEqual(["c", "a"]);
  });
});

describe("longest running vote order", () => {
  const ads = [
    ad({ ad_id: "long", brand_slug: "oldbrand", start_date: "2020-01-01T00:00:00.000Z" }),
    ad({ ad_id: "short", brand_slug: "newbrand", start_date: "2026-11-01T00:00:00.000Z" }),
    ad({ ad_id: "undated", brand_slug: "newbrand", start_date: null }),
  ];

  it("keeps newest-brand order unless longest is asked for", () => {
    expect(buildVoteQueue(ads, null, new Set()).map((item) => item.ad_id)).toEqual([
      "short",
      "undated",
      "long",
    ]);
    expect(buildVoteQueue(ads, null, new Set(), "default").map((item) => item.ad_id)).toEqual([
      "short",
      "undated",
      "long",
    ]);
    expect(buildVoteQueue(ads, null, new Set(), "longest").map((item) => item.ad_id)).toEqual([
      "long",
      "short",
      "undated",
    ]);
  });

  it("pages longest-running and continues after the current ad is voted off", () => {
    const queue = buildVoteQueue(ads, null, new Set(), "longest");
    const first = pageVoteQueue(queue, null, 1, "longest");
    expect(first.page.map((item) => item.ad_id)).toEqual(["long"]);
    expect(first.nextCursor?.startsWith("L|")).toBe(true);
    const rest = pageVoteQueue(queue, first.nextCursor, 2, "longest");
    expect(rest.page.map((item) => item.ad_id)).toEqual(["short", "undated"]);

    const without = buildVoteQueue(ads, null, new Set(["oldbrand:long"]), "longest");
    const continued = pageVoteQueue(without, first.nextCursor, 2, "longest");
    expect(continued.page.map((item) => item.ad_id)).toEqual(["short", "undated"]);
  });
});

describe("isVoteCaughtUp", () => {
  const settled = {
    ready: true,
    settled: true,
    loading: false,
    error: false,
    hasMore: false,
    visible: 0,
    remaining: 0,
  };

  it("is true only when the unvoted count has settled at zero", () => {
    expect(isVoteCaughtUp(settled)).toBe(true);
    expect(isVoteCaughtUp({ ...settled, remaining: null })).toBe(false);
    expect(isVoteCaughtUp({ ...settled, remaining: 60 })).toBe(false);
    expect(isVoteCaughtUp({ ...settled, settled: false })).toBe(false);
    expect(isVoteCaughtUp({ ...settled, loading: true })).toBe(false);
    expect(isVoteCaughtUp({ ...settled, hasMore: true })).toBe(false);
    expect(isVoteCaughtUp({ ...settled, visible: 1 })).toBe(false);
    expect(isVoteCaughtUp({ ...settled, ready: false })).toBe(false);
  });
});
