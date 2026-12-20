import { promises as fs } from "fs";
import path from "path";
import type { Ad, Brand, BrandsSeed } from "./types";
import { filterDownvotedAds, type DownvoteSource, type DownvotedAdView } from "./downvotes";
import { filterRemovedAds } from "./removals";
import {
  readDownvotedAds,
  readDownvotedSnapshot,
  scheduleViewerPurge,
} from "./downvotedAdsStore";
import { readRemovedAds } from "./removedAdsStore";

export {
  posterSrc,
  videoSrc,
  localVideoPaths,
  formatDate,
  truncate,
} from "./media";

const dataDir = path.join(process.cwd(), "public", "data");

let catalogCache: Promise<Ad[]> | null = null;

/** Unfiltered ads.json. Removal checks use this so an already-hidden ad can be retried. */
export function readAdsCatalog(): Promise<Ad[]> {
  if (process.env.NODE_ENV !== "production") {
    return fs
      .readFile(path.join(dataDir, "ads.json"), "utf8")
      .then((raw) => JSON.parse(raw) as Ad[]);
  }
  if (!catalogCache) {
    catalogCache = fs
      .readFile(path.join(dataDir, "ads.json"), "utf8")
      .then((raw) => JSON.parse(raw) as Ad[])
      .catch((err) => {
        catalogCache = null;
        throw err;
      });
  }
  return catalogCache;
}

/**
 * Catalog for the feed. Permanently removed ads and downvoted ads are omitted.
 * If R2 is not configured, the full catalog is returned.
 * This read does not purge. Viewer pages call `loadViewerCatalog`.
 */
export async function getAds(): Promise<Ad[]> {
  const [ads, removed, downvoted] = await Promise.all([
    readAdsCatalog(),
    readRemovedAds(),
    readDownvotedAds(),
  ]);
  return filterDownvotedAds(filterRemovedAds(ads, removed), downvoted);
}

export type ViewerCatalog = {
  feed: Ad[];
  downvoted: DownvotedAdView[];
  downvotedSource: DownvoteSource;
};

/**
 * Feed plus the Downvoted tab. The purge runs after this returns, on a
 * short budget, so a backlog of expired rows cannot hold the response.
 */
export async function loadViewerCatalog(): Promise<ViewerCatalog> {
  scheduleViewerPurge();
  const [ads, removed, snapshot] = await Promise.all([
    readAdsCatalog(),
    readRemovedAds(),
    readDownvotedSnapshot(),
  ]);
  const alive = filterRemovedAds(ads, removed);
  const downvotedAt = new Map(
    snapshot.items.map((entry) => [
      `${entry.brand_slug}:${entry.ad_id}`,
      entry.downvoted_at,
    ])
  );
  const feed: Ad[] = [];
  const downvoted: DownvotedAdView[] = [];
  for (const ad of alive) {
    const at = downvotedAt.get(`${ad.brand_slug}:${ad.ad_id}`);
    if (at) downvoted.push({ ...ad, downvoted_at: at });
    else feed.push(ad);
  }
  downvoted.sort((a, b) => a.downvoted_at.localeCompare(b.downvoted_at));
  return { feed, downvoted, downvotedSource: snapshot.source };
}

export async function getBrandsSeed(): Promise<BrandsSeed> {
  const raw = await fs.readFile(path.join(dataDir, "brands-seed.json"), "utf8");
  return JSON.parse(raw) as BrandsSeed;
}

/**
 * Brands shown in navigation. This intentionally includes every brand in the
 * seed, not just the original pilot wave. Ads can arrive before the seed is
 * updated, so include those slugs as a final fallback as well.
 */
export async function getNavBrands(): Promise<Brand[]> {
  const [seed, ads] = await Promise.all([getBrandsSeed(), getAds()]);
  const brands = new Map(seed.brands.map((brand) => [brand.slug, brand]));

  for (const ad of ads) {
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

  return Array.from(brands.values()).sort(
    (a, b) => a.priority - b.priority || a.name.localeCompare(b.name)
  );
}

/** @deprecated Use getNavBrands for navigation and awaiting-capture lists. */
export async function getPilotBrands(): Promise<Brand[]> {
  const seed = await getBrandsSeed();
  return seed.brands
    .filter((b) => b.wave === "pilot")
    .sort((a, b) => a.priority - b.priority);
}

export async function getAdsByBrand(brandSlug: string): Promise<Ad[]> {
  const ads = await getAds();
  return ads.filter((a) => a.brand_slug === brandSlug);
}

export async function getAd(
  lane: string,
  brandSlug: string,
  adId: string
): Promise<Ad | undefined> {
  // Downvoted ads still open from the Downvoted tab. Permanently removed ads do not.
  const [ads, removed] = await Promise.all([
    readAdsCatalog(),
    readRemovedAds(),
  ]);
  return filterRemovedAds(ads, removed).find(
    (a) => a.lane === lane && a.brand_slug === brandSlug && a.ad_id === adId
  );
}
