import type { Ad } from "./types";
import { isSafeAdKey, removedKey } from "./removals";

/**
 * Soft-downvote list. A creative stays here until it is restored or until
 * 24 hours after `downvoted_at`, when the purge permanently removes it.
 *
 * Private R2 object. `ads.json` is not rewritten.
 */
export const DOWNVOTED_BLOB_PATH = "_viewer/downvoted.json";
export const DOWNVOTED_BACKUP_PATH = "_viewer/downvoted.backup.json";

export const DOWNVOTE_GRACE_MS = 24 * 60 * 60 * 1000;

/** Client clocks more than this far in the future are replaced with server time. */
const FUTURE_SKEW_MS = 5 * 60 * 1000;
/** Older than this is treated as a bad clock, not an immediate delete. */
const MAX_PAST_SKEW_MS = 30 * 24 * 60 * 60 * 1000;

export const DOWNVOTED_NOTE =
  "Creatives downvoted in the Ad Archive viewer. Hidden from the feed until restored. Permanently removed 24 hours after downvoted_at. Weekly collectors should still honor removed-ads.json, not this list.";

export type DownvoteSource = "primary" | "backup" | "missing" | "corrupt";

export type DownvotedAd = {
  brand_slug: string;
  ad_id: string;
  downvoted_at: string;
};

export type DownvotedFile = {
  version: 1;
  note: string;
  downvoted: DownvotedAd[];
};

export type DownvotedAdView = Ad & { downvoted_at: string };

export function isDueForDeletion(downvotedAt: string, nowMs: number): boolean {
  const t = Date.parse(downvotedAt);
  if (!Number.isFinite(t)) return false;
  return nowMs - t >= DOWNVOTE_GRACE_MS;
}

/**
 * Keep a sane client timestamp so a flaky phone does not reset the 24h clock
 * and a corrupt local clock cannot force an immediate delete.
 */
export function canonicalDownvotedAt(
  input: unknown,
  nowMs: number = Date.now()
): string {
  const fallback = new Date(nowMs).toISOString();
  if (typeof input !== "string") return fallback;
  const t = Date.parse(input);
  if (!Number.isFinite(t)) return fallback;
  const skew = nowMs - t;
  if (skew < -FUTURE_SKEW_MS || skew > MAX_PAST_SKEW_MS) return fallback;
  return new Date(t).toISOString();
}

export function deletionCountdown(
  downvotedAt: string,
  nowMs: number = Date.now()
): string {
  const t = Date.parse(downvotedAt);
  if (!Number.isFinite(t)) return "deletes in 24h";
  const left = t + DOWNVOTE_GRACE_MS - nowMs;
  if (left <= 0) return "deletes soon";
  const hours = Math.floor(left / (60 * 60 * 1000));
  if (hours >= 48) {
    const days = Math.floor(hours / 24);
    const rem = hours % 24;
    return rem > 0 ? `deletes in ${days}d ${rem}h` : `deletes in ${days}d`;
  }
  if (hours >= 1) {
    const mins = Math.floor((left % (60 * 60 * 1000)) / 60000);
    return mins > 0 ? `deletes in ${hours}h ${mins}m` : `deletes in ${hours}h`;
  }
  const mins = Math.max(1, Math.ceil(left / 60000));
  return `deletes in ${mins}m`;
}

/** null when the document is not valid JSON of the expected shape. */
export function parseDownvotedFile(raw: string): DownvotedAd[] | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const rows = (data as { downvoted?: unknown }).downvoted;
  if (!Array.isArray(rows)) return null;

  const seen = new Set<string>();
  const out: DownvotedAd[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const brand = (item as { brand_slug?: unknown }).brand_slug;
    const adId = (item as { ad_id?: unknown }).ad_id;
    const at = (item as { downvoted_at?: unknown }).downvoted_at;
    if (typeof brand !== "string" || typeof adId !== "string") continue;
    if (!isSafeAdKey(brand, adId)) continue;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    const key = removedKey(brand, adId);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      brand_slug: brand,
      ad_id: adId,
      downvoted_at: new Date(at).toISOString(),
    });
  }
  return out;
}

export function serializeDownvotedFile(downvoted: DownvotedAd[]): string {
  const file: DownvotedFile = {
    version: 1,
    note: DOWNVOTED_NOTE,
    downvoted,
  };
  return JSON.stringify(file);
}

/**
 * Idempotent insert. An existing row keeps its original `downvoted_at`
 * so a retry cannot extend the grace period.
 */
export function withDownvote(
  existing: DownvotedAd[],
  brandSlug: string,
  adId: string,
  downvotedAt: string
): { downvoted: DownvotedAd[]; already: boolean; downvoted_at: string } {
  const key = removedKey(brandSlug, adId);
  const found = existing.find(
    (entry) => removedKey(entry.brand_slug, entry.ad_id) === key
  );
  if (found) {
    return {
      downvoted: existing,
      already: true,
      downvoted_at: found.downvoted_at,
    };
  }
  return {
    already: false,
    downvoted_at: downvotedAt,
    downvoted: [
      ...existing,
      { brand_slug: brandSlug, ad_id: adId, downvoted_at: downvotedAt },
    ],
  };
}

/**
 * Insert every size of one creative.
 * The first id is the card that was voted on. An existing row keeps its
 * original timestamp. Later new rows use the earliest timestamp already
 * stored for the group, so one vote shares one clock.
 */
export function withVariantDownvote(
  existing: DownvotedAd[],
  brandSlug: string,
  adIds: string[],
  downvotedAt: string
): {
  downvoted: DownvotedAd[];
  already: boolean;
  downvoted_at: string;
  changed: boolean;
} {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const adId of adIds) {
    if (seen.has(adId)) continue;
    seen.add(adId);
    ids.push(adId);
  }
  if (ids.length === 0) {
    return {
      downvoted: existing,
      already: false,
      downvoted_at: downvotedAt,
      changed: false,
    };
  }

  let rows = existing;
  let changed = false;
  let already = false;
  let storedAt = downvotedAt;
  ids.forEach((adId, index) => {
    const merged = withDownvote(
      rows,
      brandSlug,
      adId,
      index === 0 ? downvotedAt : storedAt
    );
    if (!merged.already) changed = true;
    rows = merged.downvoted;
    if (index === 0 || merged.downvoted_at < storedAt) {
      already = merged.already;
      storedAt = merged.downvoted_at;
    }
  });
  return { downvoted: rows, already, downvoted_at: storedAt, changed };
}

/** Remove one row. `changed` is false when it was already absent. */
export function withoutDownvote(
  existing: DownvotedAd[],
  brandSlug: string,
  adId: string
): { downvoted: DownvotedAd[]; changed: boolean } {
  const key = removedKey(brandSlug, adId);
  const downvoted = existing.filter(
    (entry) => removedKey(entry.brand_slug, entry.ad_id) !== key
  );
  return { downvoted, changed: downvoted.length !== existing.length };
}

/** Remove every size of one creative in one pass. */
export function withoutDownvotes(
  existing: DownvotedAd[],
  brandSlug: string,
  adIds: string[]
): { downvoted: DownvotedAd[]; changed: boolean } {
  let rows = existing;
  let changed = false;
  const seen = new Set<string>();
  for (const adId of adIds) {
    if (seen.has(adId)) continue;
    seen.add(adId);
    const next = withoutDownvote(rows, brandSlug, adId);
    rows = next.downvoted;
    changed = changed || next.changed;
  }
  return { downvoted: rows, changed };
}

/**
 * Drop rows whose stored timestamp still matches. A newer downvote
 * (restore, then downvote again) is left alone.
 */
export function withoutMatchingDownvotes(
  existing: DownvotedAd[],
  drops: { brand_slug: string; ad_id: string; downvoted_at: string }[]
): { downvoted: DownvotedAd[]; changed: boolean } {
  const dropKeys = new Set(
    drops.map(
      (entry) =>
        `${removedKey(entry.brand_slug, entry.ad_id)}@${entry.downvoted_at}`
    )
  );
  const downvoted = existing.filter(
    (entry) =>
      !dropKeys.has(
        `${removedKey(entry.brand_slug, entry.ad_id)}@${entry.downvoted_at}`
      )
  );
  return { downvoted, changed: downvoted.length !== existing.length };
}

export function filterDownvotedAds<
  T extends { brand_slug: string; ad_id: string },
>(ads: T[], downvoted: DownvotedAd[]): T[] {
  if (downvoted.length === 0) return ads;
  const keys = new Set(
    downvoted.map((entry) => removedKey(entry.brand_slug, entry.ad_id))
  );
  return ads.filter((ad) => !keys.has(removedKey(ad.brand_slug, ad.ad_id)));
}
