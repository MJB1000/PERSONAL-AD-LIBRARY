import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildVoteQueue, isVoteCaughtUp, pageVoteQueue, type VoteAd } from "@/lib/catalogQuery";
import { filterRemovedAds, removedKey, type RemovedAd } from "@/lib/removals";
import type { Ad } from "@/lib/types";
import { readVariantIndex, splitFeed } from "@/lib/variantGroups";

const catalog = JSON.parse(readFileSync("public/data/ads.json", "utf8")) as Ad[];

/**
 * Production has 942 catalog ads. The queue still has to page a small
 * surviving set and must not walk a hidden majority of removed or downvoted ads.
 */
describe("vote queue when most ads are removed or downvoted", () => {
  it("pages the surviving brands and skips the hidden majority", () => {
    expect(catalog).toHaveLength(942);
    const keep = new Set(["blundstone"]);
    const survivors = catalog.filter((ad) => keep.has(ad.brand_slug));
    const hidden = catalog.filter((ad) => !keep.has(ad.brand_slug));
    expect(survivors).toHaveLength(34);
    expect(hidden).toHaveLength(908);

    const removed: RemovedAd[] = hidden
      .filter((_, index) => index % 2 === 0)
      .map((ad) => ({
        brand_slug: ad.brand_slug,
        ad_id: ad.ad_id,
        removed_at: "2026-10-01T00:00:00.000Z",
      }));
    const downKeys = new Set(
      hidden.filter((_, index) => index % 2 === 1).map((ad) => removedKey(ad.brand_slug, ad.ad_id))
    );
    expect(removed.length + downKeys.size).toBe(hidden.length);

    const living = filterRemovedAds(catalog, removed);
    const feed = splitFeed(living, readVariantIndex(), downKeys).feed;
    const queue: VoteAd[] = buildVoteQueue(feed, null, new Set());

    expect(queue.length).toBeGreaterThan(0);
    expect(queue.length).toBeLessThanOrEqual(survivors.length);
    for (const ad of queue) {
      expect(keep.has(ad.brand_slug)).toBe(true);
      const key = removedKey(ad.brand_slug, ad.ad_id);
      expect(downKeys.has(key)).toBe(false);
      expect(removed.some((entry) => removedKey(entry.brand_slug, entry.ad_id) === key)).toBe(
        false
      );
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    for (; pages < 40; pages += 1) {
      const mark: string | null = cursor;
      const paged: { page: VoteAd[]; nextCursor: string | null } = pageVoteQueue(queue, mark, 4);
      expect(paged.page.length).toBeLessThanOrEqual(4);
      if (cursor) expect(paged.page.length).toBeGreaterThan(0);
      for (const ad of paged.page) seen.push(removedKey(ad.brand_slug, ad.ad_id));
      if (!paged.nextCursor) break;
      cursor = paged.nextCursor;
    }
    expect(pages).toBeLessThan(39);
    expect(seen).toEqual(queue.map((ad) => removedKey(ad.brand_slug, ad.ad_id)));
    expect(new Set(seen).size).toBe(seen.length);

    const first = queue[0]!;
    const afterVote = buildVoteQueue(
      feed,
      null,
      new Set([removedKey(first.brand_slug, first.ad_id)])
    );
    expect(afterVote.map((ad) => ad.ad_id)).not.toContain(first.ad_id);
    expect(afterVote.length).toBe(queue.length - 1);

    expect(
      isVoteCaughtUp({
        ready: true,
        settled: true,
        loading: false,
        error: false,
        hasMore: false,
        visible: queue.length,
        remaining: queue.length,
      })
    ).toBe(false);
    expect(
      isVoteCaughtUp({
        ready: true,
        settled: true,
        loading: false,
        error: false,
        hasMore: true,
        visible: 0,
        remaining: queue.length,
      })
    ).toBe(false);
  });
});
