/**
 * Durable removal records for creatives a viewer downvotes.
 *
 * ads.json is baked into the deployment and cannot be rewritten on Vercel.
 * Removals are stored as a private R2 JSON object at
 * `REMOVED_ADS_BLOB_PATH`. A weekly collector must read that object and
 * must not re-add any `{ brand_slug, ad_id }` pair listed in it, and must
 * not upload that creative's media again.
 *
 * R2 object keys match scripts/upload-media.mjs: the path under
 * `public/media`, without a `media/` prefix
 * (`wipertech/<adId>/poster.jpg`).
 */

export const REMOVED_ADS_BLOB_PATH = "_viewer/removed-ads.json";

export const REMOVED_ADS_NOTE =
  "Creatives permanently removed from the Ad Archive viewer. Weekly collectors must skip these brand_slug + ad_id pairs and must not upload their media again.";

/** brand_slug and ad_id as they appear in ads.json. No path separators. */
const KEY_PART = /^[a-z0-9][a-z0-9_-]{0,127}$/i;

export type RemovedAd = {
  brand_slug: string;
  ad_id: string;
  removed_at: string;
};

export type RemovedAdsFile = {
  version: 1;
  note: string;
  removed: RemovedAd[];
};

export function removedKey(brandSlug: string, adId: string): string {
  return `${brandSlug}:${adId}`;
}

export function isSafeAdKey(brandSlug: string, adId: string): boolean {
  return KEY_PART.test(brandSlug) && KEY_PART.test(adId);
}

export function adMediaPrefix(brandSlug: string, adId: string): string {
  return `${brandSlug}/${adId}/`;
}

/**
 * ads.json stores `media/{brand}/{adId}/poster.jpg`.
 * R2 object key is `{brand}/{adId}/poster.jpg`.
 */
export function mediaPublicPathToBlobKey(publicPath: string): string | null {
  if (typeof publicPath !== "string") return null;
  let path = publicPath.trim();
  if (!path || path.includes("\\") || path.includes("\0") || path.includes("..")) {
    return null;
  }
  path = path.replace(/^\/+/, "");
  if (path.startsWith("media/")) path = path.slice("media/".length);
  if (!path || path.startsWith("/")) return null;
  const parts = path.split("/");
  if (parts.length < 3) return null;
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return parts.join("/");
}

export function blobKeysForAd(ad: {
  brand_slug: string;
  ad_id: string;
  posters?: string[];
  videos?: string[];
}): string[] {
  if (!isSafeAdKey(ad.brand_slug, ad.ad_id)) return [];
  const prefix = adMediaPrefix(ad.brand_slug, ad.ad_id);
  const keys = new Set<string>();
  for (const publicPath of [...(ad.posters ?? []), ...(ad.videos ?? [])]) {
    const key = mediaPublicPathToBlobKey(publicPath);
    if (key && key.startsWith(prefix)) keys.add(key);
  }
  return [...keys];
}

/** null when the document is not valid JSON of the expected shape. */
export function parseRemovedAdsFile(raw: string): RemovedAd[] | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const removed = (data as { removed?: unknown }).removed;
  if (!Array.isArray(removed)) return null;

  const seen = new Set<string>();
  const out: RemovedAd[] = [];
  for (const item of removed) {
    if (!item || typeof item !== "object") continue;
    const brand = (item as { brand_slug?: unknown }).brand_slug;
    const adId = (item as { ad_id?: unknown }).ad_id;
    const removedAt = (item as { removed_at?: unknown }).removed_at;
    if (typeof brand !== "string" || typeof adId !== "string") continue;
    if (!isSafeAdKey(brand, adId)) continue;
    const key = removedKey(brand, adId);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      brand_slug: brand,
      ad_id: adId,
      removed_at: typeof removedAt === "string" ? removedAt : new Date(0).toISOString(),
    });
  }
  return out;
}

export function serializeRemovedAdsFile(removed: RemovedAd[]): string {
  const file: RemovedAdsFile = {
    version: 1,
    note: REMOVED_ADS_NOTE,
    removed,
  };
  return JSON.stringify(file);
}

export function withRemoval(
  existing: RemovedAd[],
  brandSlug: string,
  adId: string,
  now: Date = new Date()
): { removed: RemovedAd[]; already: boolean } {
  const key = removedKey(brandSlug, adId);
  if (existing.some((entry) => removedKey(entry.brand_slug, entry.ad_id) === key)) {
    return { removed: existing, already: true };
  }
  return {
    already: false,
    removed: [
      ...existing,
      {
        brand_slug: brandSlug,
        ad_id: adId,
        removed_at: now.toISOString(),
      },
    ],
  };
}

export function filterRemovedAds<T extends { brand_slug: string; ad_id: string }>(
  ads: T[],
  removed: RemovedAd[]
): T[] {
  if (removed.length === 0) return ads;
  const keys = new Set(removed.map((entry) => removedKey(entry.brand_slug, entry.ad_id)));
  return ads.filter((ad) => !keys.has(removedKey(ad.brand_slug, ad.ad_id)));
}
