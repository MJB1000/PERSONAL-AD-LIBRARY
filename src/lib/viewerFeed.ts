import { attachRunningDays, buildVoteQueue } from "./catalogQuery";
import { getBrandsSeed, readAdsCatalog } from "./data";
import {
  readDownvotedItemsReadonly,
  readDownvotedSnapshot,
  scheduleViewerPurge,
  type DownvoteSnapshot,
} from "./downvotedAdsStore";
import { readLikedSnapshot, type LikedSnapshot } from "./likedAdsStore";
import { filterRemovedAds, removedKey } from "./removals";
import { readRemovedAds } from "./removedAdsStore";
import type { Ad, Brand } from "./types";
import {
  adKey,
  annotateVariant,
  readVariantIndex,
  splitFeed,
  type VariantIndex,
} from "./variantGroups";

export type ViewerSnapshot = {
  /** Not permanently removed. Includes ads that are currently downvoted. */
  visible: Ad[];
  /** Feed: visible ads that are not downvoted. */
  feed: Ad[];
  downvoted: DownvoteSnapshot;
  liked: LikedSnapshot;
  brands: Brand[];
  variants: VariantIndex;
};

/**
 * One pass over the catalog for viewer APIs.
 * Expired downvotes are purged after the response, on a short budget.
 * Waiting for that purge blocked Vote: each expired row is a few R2 calls,
 * and a backlog larger than the function limit returned zero bytes.
 */
export async function loadViewerSnapshot(): Promise<ViewerSnapshot> {
  scheduleViewerPurge();
  const [catalog, removed, downvoted, liked, seed] = await Promise.all([
    readAdsCatalog(),
    readRemovedAds(),
    readDownvotedSnapshot(),
    readLikedSnapshot(),
    getBrandsSeed(),
  ]);
  const living = filterRemovedAds(catalog, removed);
  const variants = readVariantIndex();
  const livingIds = new Set(living.map((ad) => adKey(ad.brand_slug, ad.ad_id)));
  const visibleBase = living.map((ad) => annotateVariant(ad, variants, livingIds));
  const downKeys = new Set(
    downvoted.items.map((item) => removedKey(item.brand_slug, item.ad_id))
  );
  const now = Date.now();
  const visible = attachRunningDays(visibleBase, visibleBase, now);
  const feed = attachRunningDays(splitFeed(living, variants, downKeys).feed, visibleBase, now);

  const brands = new Map(seed.brands.map((brand) => [brand.slug, brand]));
  for (const ad of visible) {
    if (!brands.has(ad.brand_slug)) {
      brands.set(ad.brand_slug, {
        slug: ad.brand_slug,
        name: ad.page_name,
        priority: Number.MAX_SAFE_INTEGER,
        wave: "ads",
        website: null,
        meta_page_url: null,
        page_id: ad.page_id,
        country: "",
        status: "ad_captured",
        confidence: "unknown",
        notes: "Discovered from ads.json",
      });
    }
  }

  return {
    visible,
    feed,
    downvoted,
    liked,
    brands: [...brands.values()],
    variants,
  };
}

export function likedKeySet(liked: { brand_slug: string; ad_id: string }[]): Set<string> {
  return new Set(liked.map((item) => removedKey(item.brand_slug, item.ad_id)));
}

/**
 * How many cards the vote queue can build from the live feed.
 * Likes are not applied: an empty unvoted queue is a full swipe file, not a
 * failed read. This does not purge and does not write.
 */
export async function countLiveVoteQueue(): Promise<number> {
  const [catalog, removed, downvoted] = await Promise.all([
    readAdsCatalog(),
    readRemovedAds(),
    readDownvotedItemsReadonly(),
  ]);
  const living = filterRemovedAds(catalog, removed);
  const downKeys = new Set(
    downvoted.map((item) => removedKey(item.brand_slug, item.ad_id))
  );
  const feed = splitFeed(living, readVariantIndex(), downKeys).feed;
  return buildVoteQueue(feed, null, new Set()).length;
}
