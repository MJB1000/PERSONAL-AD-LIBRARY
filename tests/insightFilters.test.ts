import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  adMatches,
  applyInsightFilters,
  emptyInsightQuery,
  melbourneYmd,
  parseInsightFilters,
  type InsightLookup,
  type InsightQuery,
  type InsightRow,
} from "@/lib/insightFilters";
import type { Ad } from "@/lib/types";

function ad(partial: Partial<Ad> & Pick<Ad, "ad_id" | "brand_slug">): Ad {
  return {
    lane: "creative-swipe",
    page_name: partial.page_name ?? partial.brand_slug,
    page_id: "1",
    headline: null,
    body: "",
    description: null,
    caption: null,
    cta: null,
    cta_type: null,
    is_active: true,
    start_date: "2026-06-01T00:00:00.000Z",
    end_date: null,
    ads_library_link: "https://example.com",
    link_url: null,
    display_format: "VIDEO",
    posters: [],
    has_video: true,
    ...partial,
  };
}

function row(partial: Partial<InsightRow> & { hook?: string | null }): InsightRow {
  return {
    transcript: partial.transcript ?? "",
    transcript_empty: partial.transcript_empty ?? false,
    tags: {
      hook: partial.tags?.hook ?? partial.hook ?? null,
      angles: partial.tags?.angles ?? [],
      offer: partial.tags?.offer ?? ["none"],
      format: partial.tags?.format ?? "video",
      production: partial.tags?.production ?? "produced",
    },
  };
}

function lookup(rows: Record<string, InsightRow | null>, text: Record<string, string> = {}): InsightLookup {
  return {
    insight: (id) => rows[id] ?? null,
    searchText: (item) => text[item.ad_id] ?? "",
  };
}

function filters(partial: Partial<InsightQuery>): InsightQuery {
  return { ...emptyInsightQuery(), ...partial };
}

describe("insight filters", () => {
  const hex = ad({
    ad_id: "hex",
    brand_slug: "hexclad",
    page_name: "HexClad",
    has_video: true,
    start_date: "2026-06-01T14:00:00.000Z",
  });
  const tradie = ad({
    ad_id: "tr",
    brand_slug: "tradie",
    page_name: "TRADIE",
    has_video: true,
    start_date: "2026-06-01T13:59:59.000Z",
  });
  const quiet = ad({
    ad_id: "img",
    brand_slug: "blundstone",
    has_video: false,
    display_format: "IMAGE",
    start_date: null,
  });
  const bare = ad({
    ad_id: "bare",
    brand_slug: "hexclad",
    has_video: true,
    start_date: "2026-06-02",
  });
  const ads = [hex, tradie, quiet, bare];
  const rows = {
    hex: row({
      hook: "testimonial/UGC",
      tags: {
        hook: "testimonial/UGC",
        angles: ["durability", "price/value"],
        offer: ["BOGO", "sale/limited time"],
        format: "video",
        production: "ugc",
      },
      transcript: "Gordon Ramsay's 13 piece set",
    }),
    tr: row({
      hook: "demo",
      tags: {
        hook: "demo",
        angles: ["comfort"],
        offer: ["none"],
        format: "video",
        production: "produced",
      },
      transcript: "no more chafe on site",
    }),
    img: row({
      transcript: "",
      transcript_empty: null,
      tags: {
        hook: "lifestyle",
        angles: ["aesthetics"],
        offer: ["none"],
        format: "image",
        production: null,
      },
    }),
  };
  const text = {
    hex: "hexclad hexclad gordon ramsay",
    tr: "tradie tradie chafe",
    img: "blundstone boots",
    bare: "hexclad bare copy only",
  };
  const see = lookup(rows, text);

  it("matches every token, including a transcript-only hit, and ignores quotes and diacritics", () => {
    const params = new URLSearchParams("q=%22Gordon%20Ramsay%22");
    const parsed = parseInsightFilters(params);
    expect(parsed.tokens).toEqual(["gordon", "ramsay"]);
    expect(applyInsightFilters(ads, parsed, see).ads.map((item) => item.ad_id)).toEqual(["hex"]);

    const chafe = applyInsightFilters(ads, filters({ tokens: ["chafe"] }), see);
    expect(chafe.ads.map((item) => item.ad_id)).toEqual(["tr"]);

    const accented = lookup(rows, { hex: "cafe menu" });
    expect(adMatches(hex, filters({ tokens: ["café"] }), accented)).toBe(true);
    expect(applyInsightFilters(ads, filters({ tokens: ["nope-word"] }), see).ads).toEqual([]);
  });

  it("filters brand and format, and ugc implies video", () => {
    expect(applyInsightFilters(ads, filters({ brand: "hexclad" }), see).ads.map((item) => item.ad_id)).toEqual([
      "hex",
      "bare",
    ]);
    expect(applyInsightFilters(ads, filters({ format: "image" }), see).ads.map((item) => item.ad_id)).toEqual([
      "img",
    ]);
    expect(applyInsightFilters(ads, filters({ format: "video" }), see).ads.map((item) => item.ad_id).sort()).toEqual([
      "bare",
      "hex",
      "tr",
    ]);
    expect(applyInsightFilters(ads, filters({ format: "ugc" }), see).ads.map((item) => item.ad_id)).toEqual(["hex"]);
    expect(applyInsightFilters(ads, filters({ format: "produced" }), see).ads.map((item) => item.ad_id)).toEqual([
      "tr",
    ]);
  });

  it("applies inclusive Melbourne dates and drops undated ads only when a date is set", () => {
    expect(melbourneYmd("2026-06-01T14:00:00.000Z")).toBe("2026-06-02");
    expect(melbourneYmd("2026-06-01T13:59:59.000Z")).toBe("2026-06-01");
    expect(melbourneYmd("2026-06-02")).toBe("2026-06-02");
    expect(melbourneYmd(null)).toBeNull();

    const day = applyInsightFilters(ads, filters({ from: "2026-06-02", to: "2026-06-02" }), see);
    expect(day.ads.map((item) => item.ad_id).sort()).toEqual(["bare", "hex"]);
    const earlier = applyInsightFilters(ads, filters({ to: "2026-06-01" }), see);
    expect(earlier.ads.map((item) => item.ad_id)).toEqual(["tr"]);
    expect(applyInsightFilters(ads, emptyInsightQuery(), see).ads.map((item) => item.ad_id)).toContain("img");
  });

  it("ORs values inside a field and ANDs fields, and offer=none means no offer", () => {
    const both = applyInsightFilters(
      ads,
      filters({ hooks: ["testimonial/UGC", "demo"], offers: ["BOGO"] }),
      see
    );
    expect(both.ads.map((item) => item.ad_id)).toEqual(["hex"]);
    const none = applyInsightFilters(ads, filters({ offers: ["none"] }), see);
    expect(none.ads.map((item) => item.ad_id).sort()).toEqual(["bare", "img", "tr"]);
    const angle = applyInsightFilters(ads, filters({ angles: ["comfort", "gifting"] }), see);
    expect(angle.ads.map((item) => item.ad_id)).toEqual(["tr"]);
  });

  it("ignores unknown vocabulary and ads with no insight row", () => {
    const parsed = parseInsightFilters(
      new URLSearchParams("hook=not-a-hook,demo&angle=nope&offer=BOGO&format=poster&from=2026-13-40")
    );
    expect(parsed.hooks).toEqual(["demo"]);
    expect(parsed.angles).toEqual([]);
    expect(parsed.offers).toEqual(["BOGO"]);
    expect(parsed.format).toBeNull();
    expect(parsed.from).toBeNull();
    expect(activeFilterCount(parsed)).toBe(2);

    const weird = lookup({
      hex: row({
        tags: {
          hook: "made-up",
          angles: ["not-real"],
          offer: ["free yacht"],
          format: "video",
          production: "ugc",
        },
      }),
    });
    const result = applyInsightFilters([hex, bare], filters({ hooks: ["demo"] }), weird);
    expect(result.ads).toEqual([]);
    expect(result.facets.hook.demo).toBe(0);
    const open = applyInsightFilters([hex, bare], emptyInsightQuery(), weird);
    expect(open.facets.hook.demo).toBe(0);
    expect(open.facets.format.ugc).toBe(1);
    expect(open.facets.offer.none).toBe(2);
  });

  it("counts a facet over the set filtered by the other fields", () => {
    const result = applyInsightFilters(ads, filters({ brand: "hexclad", format: "ugc" }), see);
    expect(result.ads.map((item) => item.ad_id)).toEqual(["hex"]);
    expect(result.facets.hook["testimonial/UGC"]).toBe(1);
    expect(result.facets.format.video).toBe(2);
    expect(result.facets.format.ugc).toBe(1);
    expect(result.facets.brand.hexclad).toBe(1);
    expect(result.facets.offer.BOGO).toBe(1);
  });

  it("reads brand from brand or voteBrand", () => {
    expect(parseInsightFilters(new URLSearchParams("voteBrand=hexclad")).brand).toBe("hexclad");
    expect(parseInsightFilters(new URLSearchParams("brand=tradie&voteBrand=hexclad")).brand).toBe("tradie");
  });
});
