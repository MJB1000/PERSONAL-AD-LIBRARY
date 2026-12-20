import {
  filterAndSortAds,
  compareLongestRunning,
  effectiveRunningDays,
  runningDayMap,
  runningDays,
  runningGroupKey,
} from "./adFilters";
import { removedKey } from "./removals";
import { EMPTY_PUBLIC_INSIGHT, type PublicInsight } from "./insightCards";
import type { Ad, AdSort, AdTimeWindow, VoteOrder } from "./types";

/** Grid card. Copy body stays off the wire until the ad is opened or downloaded. */
export type AdCard = {
  lane: string;
  brand_slug: string;
  page_name: string;
  ad_id: string;
  headline: string | null;
  start_date: string | null;
  display_format: string | null;
  has_video: boolean;
  poster: string | null;
  /** Other sizes of this creative, not counting the card itself. */
  extra_sizes: number;
  variant_ids: string[];
  /** Longest member of the creative. Null when the group has no start date. */
  running_days: number | null;
  tags: PublicInsight["tags"];
  has_transcript: boolean;
  transcript_empty: boolean | null;
};

export function toCard(ad: Ad, insight: PublicInsight = EMPTY_PUBLIC_INSIGHT): AdCard {
  return {
    lane: ad.lane,
    brand_slug: ad.brand_slug,
    page_name: ad.page_name,
    ad_id: ad.ad_id,
    headline: ad.headline ?? null,
    start_date: ad.start_date,
    display_format: ad.display_format,
    has_video: Boolean(ad.has_video),
    poster: ad.posters?.[0] ?? null,
    extra_sizes: Math.max(0, (ad.variant_count ?? 1) - 1),
    variant_ids: (ad.variants ?? []).map((variant) => variant.ad_id),
    running_days: effectiveRunningDays(ad),
    tags: insight.tags,
    has_transcript: insight.has_transcript,
    transcript_empty: insight.transcript_empty,
  };
}

/**
 * Copy the longest member's running days onto each card.
 * `members` is the full set (every size). `cards` may already be one per creative.
 */
export function attachRunningDays<T extends Ad>(
  cards: T[],
  members: T[],
  nowMs: number = Date.now()
): T[] {
  const days = runningDayMap(members, nowMs);
  return cards.map((ad) => {
    const groupDays = days.get(runningGroupKey(ad));
    return {
      ...ad,
      running_days: groupDays !== undefined ? groupDays : runningDays(ad, nowMs),
    };
  });
}

export function parseVoteOrder(value: string | null | undefined): VoteOrder {
  return value === "longest" ? "longest" : "default";
}

function startMs(iso: string | null): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

/** Negative when `a` should appear before `b` (newer first, then ad id). */
export function compareNewest(
  a: { start_date: string | null; ad_id: string },
  b: { start_date: string | null; ad_id: string }
): number {
  const as = startMs(a.start_date);
  const bs = startMs(b.start_date);
  if (as == null && bs == null) return a.ad_id.localeCompare(b.ad_id);
  if (as == null) return 1;
  if (bs == null) return -1;
  if (as !== bs) return bs - as;
  return a.ad_id.localeCompare(b.ad_id);
}

export function encodeCursor(ad: {
  start_date: string | null;
  ad_id: string;
}): string {
  return `${ad.start_date ?? ""}|${ad.ad_id}`;
}

export function decodeCursor(
  cursor: string
): { start_date: string | null; ad_id: string } | null {
  const bar = cursor.indexOf("|");
  if (bar < 0) return null;
  const adId = cursor.slice(bar + 1);
  if (!adId) return null;
  const start = cursor.slice(0, bar);
  return { start_date: start || null, ad_id: adId };
}

/** Local likes and pending removals the client asks the queue to skip. */
export const MAX_VOTE_EXCLUDES = 300;

export type VoteAd = Ad & { brandRecency: number };

function explicitAddedMs(ad: Ad): number | null {
  const extra = ad as Ad & { captured_at?: unknown; added_at?: unknown };
  let best: number | null = null;
  for (const raw of [extra.captured_at, extra.added_at]) {
    let parsed: number | null = null;
    if (typeof raw === "number" && Number.isFinite(raw)) parsed = raw;
    else if (typeof raw === "string") {
      const t = Date.parse(raw);
      if (Number.isFinite(t)) parsed = t;
    }
    if (parsed != null && (best == null || parsed > best)) best = parsed;
  }
  return best;
}

/**
 * How recently this brand was added to the catalog.
 * An explicit capture/added time outranks file position. Otherwise the
 * latest index in `ads` (catalog order) wins, so a brand appended today
 * sorts ahead of older brands even when its start dates are older.
 */
function brandRecencyBySlug(ads: Ad[]): Map<string, number> {
  const scores = new Map<string, number>();
  for (let index = 0; index < ads.length; index += 1) {
    const ad = ads[index]!;
    const score = explicitAddedMs(ad) ?? index;
    const prev = scores.get(ad.brand_slug);
    if (prev == null || score > prev) scores.set(ad.brand_slug, score);
  }
  return scores;
}

/** Negative when `a` should appear before `b` (newer brand, then newer start). */
export function compareVoteQueue(
  a: { brandRecency: number; start_date: string | null; ad_id: string },
  b: { brandRecency: number; start_date: string | null; ad_id: string }
): number {
  if (a.brandRecency !== b.brandRecency) return b.brandRecency - a.brandRecency;
  return compareNewest(a, b);
}

export function encodeVoteCursor(ad: {
  brandRecency: number;
  start_date: string | null;
  ad_id: string;
}): string {
  return `${ad.brandRecency}|${ad.start_date ?? ""}|${ad.ad_id}`;
}

export function decodeVoteCursor(cursor: string): {
  brandRecency: number;
  start_date: string | null;
  ad_id: string;
} | null {
  const bar = cursor.indexOf("|");
  if (bar <= 0) return null;
  const brandRecency = Number(cursor.slice(0, bar));
  if (!Number.isFinite(brandRecency)) return null;
  const rest = decodeCursor(cursor.slice(bar + 1));
  if (!rest) return null;
  return { brandRecency, start_date: rest.start_date, ad_id: rest.ad_id };
}

/**
 * Every unvoted ad: no start-date window and no seen filter.
 * `ads` is the live feed in catalog order (removed and downvoted ads are
 * already gone). `exclude` is liked keys plus anything the client is hiding.
 * Brand recency is scored on the full list before those skips, so a cursor
 * stays put when an ad is voted off.
 */
export function buildVoteQueue(
  ads: Ad[],
  brand: string | null,
  exclude: Set<string>,
  order: VoteOrder = "default",
  include?: (ad: Ad) => boolean
): VoteAd[] {
  const recency = brandRecencyBySlug(ads);
  const filtered: VoteAd[] = [];
  for (const ad of ads) {
    if (brand && ad.brand_slug !== brand) continue;
    if (exclude.has(removedKey(ad.brand_slug, ad.ad_id))) continue;
    if (include && !include(ad)) continue;
    filtered.push({ ...ad, brandRecency: recency.get(ad.brand_slug) ?? 0 });
  }
  if (order === "longest") {
    const now = Date.now();
    for (const ad of filtered) {
      if (ad.running_days === undefined) ad.running_days = runningDays(ad, now);
    }
    filtered.sort((a, b) => compareLongestRunning(a, b, now));
    return filtered;
  }
  filtered.sort(compareVoteQueue);
  return filtered;
}

export function encodeLongestCursor(ad: {
  running_days?: number | null;
  ad_id: string;
}): string {
  return `L|${ad.running_days ?? ""}|${ad.ad_id}`;
}

export function decodeLongestCursor(
  cursor: string
): { running_days: number | null; ad_id: string } | null {
  if (!cursor.startsWith("L|")) return null;
  const rest = cursor.slice(2);
  const bar = rest.indexOf("|");
  if (bar < 0) return null;
  const adId = rest.slice(bar + 1);
  if (!adId) return null;
  const daysRaw = rest.slice(0, bar);
  if (!daysRaw) return { running_days: null, ad_id: adId };
  const running_days = Number(daysRaw);
  if (!Number.isFinite(running_days)) return null;
  return { running_days, ad_id: adId };
}

export function pageVoteQueue<
  T extends {
    brandRecency: number;
    start_date: string | null;
    ad_id: string;
    running_days?: number | null;
  },
>(
  sorted: T[],
  cursor: string | null,
  limit: number,
  order: VoteOrder = "default"
): { page: T[]; nextCursor: string | null } {
  const size = Math.max(1, limit);
  const encode = order === "longest" ? encodeLongestCursor : encodeVoteCursor;
  let start = 0;
  if (cursor) {
    const exact = sorted.findIndex((item) => encode(item) === cursor);
    if (exact >= 0) {
      start = exact + 1;
    } else if (order === "longest") {
      const mark = decodeLongestCursor(cursor);
      if (!mark) return { page: [], nextCursor: null };
      const idx = sorted.findIndex((item) => compareLongestRunning(item, mark) > 0);
      start = idx < 0 ? sorted.length : idx;
    } else {
      const mark = decodeVoteCursor(cursor);
      if (!mark) return { page: [], nextCursor: null };
      const idx = sorted.findIndex((item) => compareVoteQueue(item, mark) > 0);
      start = idx < 0 ? sorted.length : idx;
    }
  }
  const page = sorted.slice(start, start + size);
  const last = page[page.length - 1];
  const more = start + page.length < sorted.length;
  return {
    page,
    nextCursor: more && last ? encode(last) : null,
  };
}

/** Empty-state copy is only true when the unvoted count has settled at zero. */
export function isVoteCaughtUp(state: {
  ready: boolean;
  settled: boolean;
  loading: boolean;
  error: boolean;
  hasMore: boolean;
  visible: number;
  remaining: number | null;
}): boolean {
  return (
    state.ready &&
    state.settled &&
    !state.loading &&
    !state.error &&
    !state.hasMore &&
    state.visible === 0 &&
    state.remaining === 0
  );
}

export function browseAds(
  ads: Ad[],
  brand: string,
  sort: AdSort,
  window: AdTimeWindow
): Ad[] {
  return filterAndSortAds(ads, sort, "all", window, brand);
}

/**
 * Page through an already-sorted list.
 * A cursor that is no longer in the list (just voted) continues after the
 * spot where that ad would have been, so the next page does not repeat
 * newer ads and does not restart.
 */
export function pageSorted<T extends { start_date: string | null; ad_id: string }>(
  sorted: T[],
  cursor: string | null,
  limit: number,
  order: "newest" | "exact"
): { page: T[]; nextCursor: string | null } {
  const size = Math.max(1, limit);
  let start = 0;
  if (cursor) {
    const exact = sorted.findIndex((item) => encodeCursor(item) === cursor);
    if (exact >= 0) {
      start = exact + 1;
    } else if (order === "newest") {
      const mark = decodeCursor(cursor);
      if (!mark) return { page: [], nextCursor: null };
      const idx = sorted.findIndex((item) => compareNewest(item, mark) > 0);
      start = idx < 0 ? sorted.length : idx;
    } else {
      return { page: [], nextCursor: null };
    }
  }
  const page = sorted.slice(start, start + size);
  const last = page[page.length - 1];
  const more = start + page.length < sorted.length;
  return {
    page,
    nextCursor: more && last ? encodeCursor(last) : null,
  };
}
