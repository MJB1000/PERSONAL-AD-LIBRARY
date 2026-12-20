import { describe, expect, it } from "vitest";
import type { Ad } from "@/lib/types";
import {
  HASH_MAX_DISTANCE,
  aspectLabel,
  collapseRefs,
  creativeCopyKey,
  dHashFromRgba,
  groupCreatives,
  hammingHex,
  indexGroups,
  normalizeLink,
  parseMp4DurationMs,
  splitFeed,
  uniteVariantGroups,
  type CreativeFact,
  type GroupableAd,
} from "@/lib/variantGroups";

function ad(partial: Partial<GroupableAd> & Pick<GroupableAd, "ad_id">): GroupableAd {
  return {
    brand_slug: "darche",
    body: "Spring sale is on. Longer days, warmer weather.",
    headline: "Spring Sale Is On",
    link_url: "https://www.darche.com.au/sale?utm_source=meta",
    start_date: "2026-09-16T07:00:00.000Z",
    has_video: true,
    ...partial,
  };
}

function fact(partial: Partial<CreativeFact> = {}): CreativeFact {
  return {
    hash: "0000000000000000",
    width: 1080,
    height: 1920,
    durationMs: 15000,
    ...partial,
  };
}

function factsFor(rows: Array<[string, CreativeFact]>): Map<string, CreativeFact> {
  return new Map(rows.map(([id, row]) => [`darche:${id}`, row]));
}

describe("variant grouping", () => {
  it("normalizes copy and strips tracking from the landing URL", () => {
    expect(creativeCopyKey(ad({ ad_id: "1" }))).toBe(
      creativeCopyKey(
        ad({
          ad_id: "2",
          body: "  SPRING   sale is on. Longer days, warmer weather. ",
          link_url: "http://darche.com.au/sale/?utm_campaign=spring&fbclid=abc",
        })
      )
    );
    expect(normalizeLink("https://umbremo.com/products/umbrella")).not.toBe(
      normalizeLink("https://umbremo.com/pages/folding-umbrella-adv-1")
    );
  });

  it("merges the same poster and keeps a different hook separate", () => {
    const same = "aaaaaaaaaaaaaaaa";
    const other = "5555555555555555";
    expect(hammingHex(same, same)).toBe(0);
    expect(hammingHex(same, other)).toBeGreaterThan(HASH_MAX_DISTANCE);

    const groups = groupCreatives(
      [
        ad({ ad_id: "b", start_date: "2026-09-16T10:00:00.000Z" }),
        ad({ ad_id: "a" }),
        ad({ ad_id: "hook", body: "A different opening line for this video." }),
        ad({ ad_id: "later", start_date: "2026-09-20T07:00:00.000Z" }),
        ad({ ad_id: "other-brand", brand_slug: "yeti" }),
      ],
      new Map([
        ["darche:a", fact({ hash: same, width: 1080, height: 1350 })],
        ["darche:b", fact({ hash: same, width: 720, height: 1280 })],
        ["darche:hook", fact({ hash: other })],
        ["darche:later", fact({ hash: same })],
        ["yeti:other-brand", fact({ hash: same })],
      ])
    );

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      id: "darche:a",
      representative_id: "a",
      members: [{ ad_id: "a", label: "4:5" }, { ad_id: "b", label: "9:16" }],
    });
  });

  it("merges the same picture when the copy differs, and a near hash", () => {
    const groups = groupCreatives(
      [
        ad({ ad_id: "a", body: "Five decades of tools. In store at Auto One." }),
        ad({ ad_id: "b", body: "Five decades of tools. In store at Power Tools Plus." }),
        ad({ ad_id: "near", body: "Five decades of tools. In store at Toolmart." }),
        ad({ ad_id: "hook", body: "A different opening line for this video." }),
      ],
      factsFor([
        ["a", fact({ hash: "0000000000000000" })],
        ["b", fact({ hash: "0000000000000000" })],
        ["near", fact({ hash: "0000000000000001" })],
        ["hook", fact({ hash: "ffffffffffffffff" })],
      ])
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((member) => member.ad_id).sort()).toEqual([
      "a",
      "b",
      "near",
    ]);
    expect(hammingHex("0000000000000000", "0000000000000001")).toBeLessThanOrEqual(
      HASH_MAX_DISTANCE
    );
  });

  it("merges same posters within 72h of each other past an older different picture", () => {
    const same = "aaaaaaaaaaaaaaaa";
    const other = "5555555555555555";
    const groups = groupCreatives(
      [
        ad({ ad_id: "old", start_date: "2026-09-16T07:00:00.000Z" }),
        ad({ ad_id: "a", start_date: "2026-09-18T07:00:00.000Z" }),
        ad({ ad_id: "b", start_date: "2026-09-20T07:00:00.000Z" }),
      ],
      factsFor([
        ["old", fact({ hash: other })],
        ["a", fact({ hash: same })],
        ["b", fact({ hash: same })],
      ])
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((member) => member.ad_id).sort()).toEqual(["a", "b"]);
  });

  it("keeps a published group whose posters are gone and folds in a new match", () => {
    const previous = groupCreatives(
      [ad({ ad_id: "a" }), ad({ ad_id: "b" })],
      factsFor([
        ["a", fact({ hash: "0000000000000000", width: 1080, height: 1350 })],
        ["b", fact({ hash: "0000000000000000", width: 720, height: 1280 })],
      ])
    );
    const kept = uniteVariantGroups(
      [],
      previous,
      [ad({ ad_id: "a" }), ad({ ad_id: "b" }), ad({ ad_id: "c" })],
      factsFor([
        ["a", fact({ hash: null, width: null, height: null, durationMs: null })],
        ["b", fact({ hash: null, width: null, height: null, durationMs: null })],
      ])
    );
    expect(kept).toHaveLength(1);
    expect(kept[0]?.members.map((member) => member.ad_id).sort()).toEqual(["a", "b"]);
    expect(kept[0]?.members.find((member) => member.ad_id === "a")).toMatchObject({
      width: 1080,
      height: 1350,
      label: "4:5",
    });

    const folded = uniteVariantGroups(
      groupCreatives(
        [ad({ ad_id: "b" }), ad({ ad_id: "c", body: "Same picture, different retailer." })],
        factsFor([
          ["b", fact({ hash: "0000000000000000" })],
          ["c", fact({ hash: "0000000000000000" })],
        ])
      ),
      previous,
      [ad({ ad_id: "a" }), ad({ ad_id: "b" }), ad({ ad_id: "c", body: "Same picture, different retailer." })],
      factsFor([
        ["a", fact({ hash: null, width: null, height: null, durationMs: null })],
        ["b", fact({ hash: "0000000000000000" })],
        ["c", fact({ hash: "0000000000000000" })],
      ])
    );
    expect(folded).toHaveLength(1);
    expect(folded[0]?.members.map((member) => member.ad_id).sort()).toEqual(["a", "b", "c"]);
  });

  it("merges the same video file when the posters differ", () => {
    const groups = groupCreatives(
      [
        ad({ ad_id: "a", body: "Retailer cut A" }),
        ad({ ad_id: "b", body: "Retailer cut B" }),
        ad({ ad_id: "other", body: "Retailer cut C" }),
      ],
      factsFor([
        ["a", fact({ hash: "aaaaaaaaaaaaaaaa", videoKey: "1000:15000:abc" })],
        ["b", fact({ hash: "5555555555555555", videoKey: "1000:15000:abc" })],
        ["other", fact({ hash: "ffffffffffffffff", videoKey: "1000:30000:xyz" })],
      ])
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((member) => member.ad_id).sort()).toEqual(["a", "b"]);
  });

  it("does not merge when the poster hash is missing or the videos differ in length", () => {
    const hash = "bbbbbbbbbbbbbbbb";
    const missing = groupCreatives(
      [ad({ ad_id: "1" }), ad({ ad_id: "2" })],
      factsFor([
        ["1", fact({ hash })],
        ["2", fact({ hash: null })],
      ])
    );
    expect(missing).toEqual([]);

    const durations = groupCreatives(
      [ad({ ad_id: "1" }), ad({ ad_id: "2" }), ad({ ad_id: "3" })],
      factsFor([
        ["1", fact({ hash, durationMs: 15000 })],
        ["2", fact({ hash, durationMs: 15400 })],
        ["3", fact({ hash, durationMs: 32000 })],
      ])
    );
    const ids = durations.map((group) => group.members.map((member) => member.ad_id).sort());
    expect(ids).toEqual([["1", "2"]]);
  });

  it("picks a 4:5 video over a larger square, then a 9:16, then the newest", () => {
    const hash = "cccccccccccccccc";
    const groups = groupCreatives(
      [
        ad({ ad_id: "square", has_video: true }),
        ad({ ad_id: "story", has_video: true }),
        ad({ ad_id: "feed", has_video: true }),
        ad({ ad_id: "old", has_video: false, start_date: "2026-09-15T07:00:00.000Z" }),
      ],
      factsFor([
        ["square", fact({ hash, width: 2000, height: 2000 })],
        ["story", fact({ hash, width: 1080, height: 1920 })],
        ["feed", fact({ hash, width: 1080, height: 1350 })],
        ["old", fact({ hash, width: 4000, height: 4000, durationMs: null })],
      ])
    );
    expect(groups[0]?.representative_id).toBe("feed");
    expect(groups[0]?.members.map((member) => member.ad_id)).toEqual([
      "feed",
      "story",
      "old",
      "square",
    ]);
  });

  it("hashes a solid gradient differently from a flat frame", () => {
    function rgba(fill: (x: number, y: number) => number): Uint8Array {
      const data = new Uint8Array(16 * 16 * 4);
      for (let y = 0; y < 16; y += 1) {
        for (let x = 0; x < 16; x += 1) {
          const i = (y * 16 + x) * 4;
          const v = fill(x, y);
          data[i] = v;
          data[i + 1] = v;
          data[i + 2] = v;
          data[i + 3] = 255;
        }
      }
      return data;
    }
    const flat = dHashFromRgba(rgba(() => 40), 16, 16);
    const again = dHashFromRgba(rgba(() => 40), 16, 16);
    const stripes = new Uint8Array(9 * 8 * 4);
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const i = (y * 9 + x) * 4;
        const v = x % 2 === 0 ? 255 : 0;
        stripes[i] = v;
        stripes[i + 1] = v;
        stripes[i + 2] = v;
        stripes[i + 3] = 255;
      }
    }
    const striped = dHashFromRgba(stripes, 9, 8);
    expect(flat).toBeTruthy();
    expect(hammingHex(flat!, again!)).toBe(0);
    expect(hammingHex(flat!, striped!)).toBeGreaterThan(HASH_MAX_DISTANCE);
    expect(aspectLabel(1080, 1350)).toBe("4:5");
    expect(aspectLabel(1080, 1920)).toBe("9:16");
  });

  it("reads an mvhd duration and ignores a slice without one", () => {
    const buf = new Uint8Array(48);
    buf[0] = 0;
    buf[1] = 0;
    buf[2] = 0;
    buf[3] = 32;
    buf[4] = 0x6d;
    buf[5] = 0x76;
    buf[6] = 0x68;
    buf[7] = 0x64;
    // timescale 1000 at offset 16 from 'm', duration 15000 at offset 20
    buf[4 + 16] = 0;
    buf[4 + 17] = 0;
    buf[4 + 18] = 0x03;
    buf[4 + 19] = 0xe8;
    buf[4 + 20] = 0;
    buf[4 + 21] = 0;
    buf[4 + 22] = 0x3a;
    buf[4 + 23] = 0x98;
    expect(parseMp4DurationMs(buf)).toBe(15000);
    expect(parseMp4DurationMs(new Uint8Array(16))).toBeNull();
  });
});

describe("variant votes", () => {
  const groups = groupCreatives(
    [ad({ ad_id: "feed" }), ad({ ad_id: "story" })],
    factsFor([
      ["feed", fact({ width: 1080, height: 1350 })],
      ["story", fact({ hash: "0000000000000000", width: 720, height: 1280 })],
    ])
  );
  const index = indexGroups(groups);

  function full(id: string): Ad {
    return {
      lane: "creative-swipe",
      brand_slug: "darche",
      page_name: "Darche",
      page_id: "1",
      ad_id: id,
      body: "copy",
      headline: null,
      description: null,
      caption: null,
      cta: null,
      cta_type: null,
      is_active: true,
      start_date: "2026-09-16T07:00:00.000Z",
      end_date: null,
      ads_library_link: "https://example.com",
      link_url: null,
      display_format: "VIDEO",
      posters: [],
      has_video: true,
    };
  }

  it("shows one card and maps a like or downvote on any size to the group", () => {
    const ads = [full("feed"), full("story"), full("solo")];
    const open = splitFeed(ads, index, new Set());
    expect(open.feed.map((item) => item.ad_id).sort()).toEqual(["feed", "solo"]);
    expect(open.feed.find((item) => item.ad_id === "feed")?.variant_count).toBe(2);

    const liked = collapseRefs(
      [{ brand_slug: "darche", ad_id: "story", liked_at: "2026-10-01T00:00:00.000Z" }],
      index,
      (item) => item.liked_at
    );
    expect(liked).toEqual([
      { brand_slug: "darche", ad_id: "feed", liked_at: "2026-10-01T00:00:00.000Z" },
    ]);

    const down = splitFeed(ads, index, new Set(["darche:story"]));
    expect(down.feed.map((item) => item.ad_id)).toEqual(["solo"]);
    expect(down.downvoted.map((item) => item.ad_id)).toEqual(["feed"]);
    expect(down.downvoted[0]?.variant_count).toBe(2);
  });
});
