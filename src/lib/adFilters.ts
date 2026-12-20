import type { Ad, AdSort, AdTimeWindow, AdTypeFilter } from "./types";

export const SORT_OPTIONS: { value: AdSort; label: string }[] = [
  { value: "recent", label: "Recent" },
  { value: "oldest", label: "Oldest" },
  { value: "longest", label: "Longest running" },
  { value: "brand", label: "Brand A–Z" },
];

export const TYPE_OPTIONS: { value: AdTypeFilter; label: string }[] = [
  { value: "all", label: "All types" },
  { value: "IMAGE", label: "Image" },
  { value: "VIDEO", label: "Video" },
  { value: "CAROUSEL", label: "Carousel" },
  { value: "DCO", label: "DCO" },
  { value: "DPA", label: "DPA" },
];

export const WINDOW_OPTIONS: { value: AdTimeWindow; label: string }[] = [
  { value: "14d", label: "Last 14 days" },
  { value: "all", label: "All time" },
];

export const SORT_STORAGE_KEY = "ad-archive-sort";
export const TYPE_STORAGE_KEY = "ad-archive-type";
export const WINDOW_STORAGE_KEY = "ad-archive-window";
export const BRAND_STORAGE_KEY = "ad-archive-brand";
export const FILTERS_EVENT = "ad-archive-filters";

export function publishBrowseFilters(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(FILTERS_EVENT));
}

export function isAdSort(v: string | null | undefined): v is AdSort {
  return v === "recent" || v === "oldest" || v === "longest" || v === "brand";
}

export function isAdTypeFilter(v: string | null | undefined): v is AdTypeFilter {
  return (
    v === "all" ||
    v === "IMAGE" ||
    v === "VIDEO" ||
    v === "CAROUSEL" ||
    v === "DCO" ||
    v === "DPA"
  );
}

export function isAdTimeWindow(
  v: string | null | undefined
): v is AdTimeWindow {
  return v === "14d" || v === "all";
}

export function matchesType(ad: Ad, type: AdTypeFilter): boolean {
  if (type === "all") return true;
  return (ad.display_format ?? "").toUpperCase() === type;
}

export function presentTypes(ads: Ad[]): AdTypeFilter[] {
  const seen = new Set<string>();
  for (const ad of ads) {
    const f = (ad.display_format ?? "").toUpperCase();
    if (f) seen.add(f);
  }
  return TYPE_OPTIONS.filter(
    (o) => o.value === "all" || seen.has(o.value)
  ).map((o) => o.value);
}

function startMs(ad: Ad): number | null {
  if (!ad.start_date) return null;
  const t = Date.parse(ad.start_date);
  return Number.isFinite(t) ? t : null;
}

function endMs(ad: Ad): number | null {
  if (!ad.end_date) return null;
  const t = Date.parse(ad.end_date);
  return Number.isFinite(t) ? t : null;
}

/**
 * Cutoff = now − 14 days (same absolute duration as Melbourne wall-clock
 * "last 14 days"; ISO start/end dates are compared as UTC ms).
 * An ad intersects the window if:
 * - start_date is within the last 14 days, OR
 * - it started earlier and was still running into the window
 *   (end_date null / is_active, or end_date >= cutoff).
 */
export function fourteenDayCutoffMs(nowMs: number = Date.now()): number {
  return nowMs - 14 * 24 * 60 * 60 * 1000;
}

export function intersectsLast14Days(
  ad: Ad,
  nowMs: number = Date.now()
): boolean {
  const cutoff = fourteenDayCutoffMs(nowMs);
  const start = startMs(ad);
  if (start == null) return false;
  if (start >= cutoff) return true;
  // Started earlier — still running into the window?
  const end = endMs(ad);
  if (end == null || ad.is_active) return true;
  if (end >= cutoff) return true;
  return false;
}

export function matchesWindow(ad: Ad, window: AdTimeWindow): boolean {
  if (window === "all") return true;
  return intersectsLast14Days(ad);
}

function cmpNullsLast(
  a: number | null,
  b: number | null,
  desc: boolean
): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return desc ? b - a : a - b;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export type RunningSpan = {
  ad_id?: string;
  brand_slug?: string;
  start_date?: string | null;
  end_date?: string | null;
  is_active?: boolean;
  variant_group?: string;
  running_days?: number | null;
};

/** Variant group id, or this ad alone when it is not in a group. */
export function runningGroupKey(ad: RunningSpan): string {
  if (ad.variant_group) return ad.variant_group;
  if (ad.brand_slug && ad.ad_id) return `${ad.brand_slug}:${ad.ad_id}`;
  return ad.ad_id ?? "";
}

/**
 * Whole days from start_date to end_date when the ad is inactive and has an
 * end date, otherwise to `nowMs`. No start date (or an unparseable one) is
 * null so those ads sort last.
 */
export function runningDays(ad: RunningSpan, nowMs: number = Date.now()): number | null {
  if (!ad.start_date) return null;
  const start = Date.parse(ad.start_date);
  if (!Number.isFinite(start)) return null;
  let end = nowMs;
  if (ad.is_active === false && ad.end_date) {
    const parsed = Date.parse(ad.end_date);
    if (Number.isFinite(parsed)) end = parsed;
  }
  return Math.max(0, Math.floor((end - start) / DAY_MS));
}

/** Longest member of a creative. Null only when every member lacks a start date. */
export function longestRunningDays(
  ads: RunningSpan[],
  nowMs: number = Date.now()
): number | null {
  let best: number | null = null;
  for (const ad of ads) {
    const days = runningDays(ad, nowMs);
    if (days == null) continue;
    if (best == null || days > best) best = days;
  }
  return best;
}

/** Group id → longest member. Ads without a variant group are their own group. */
export function runningDayMap(
  ads: RunningSpan[],
  nowMs: number = Date.now()
): Map<string, number | null> {
  const groups = new Map<string, RunningSpan[]>();
  for (const ad of ads) {
    const id = runningGroupKey(ad);
    if (!id) continue;
    const list = groups.get(id);
    if (list) list.push(ad);
    else groups.set(id, [ad]);
  }
  const out = new Map<string, number | null>();
  for (const [id, members] of groups) out.set(id, longestRunningDays(members, nowMs));
  return out;
}

/** Stamped group days win. Otherwise compute from this ad's own dates. */
export function effectiveRunningDays(ad: RunningSpan, nowMs: number = Date.now()): number | null {
  if ("running_days" in ad && ad.running_days !== undefined) return ad.running_days;
  return runningDays(ad, nowMs);
}

/** Longer first. Missing start dates last. `ad_id` breaks ties. */
export function compareLongestRunning(a: RunningSpan, b: RunningSpan, nowMs: number = Date.now()): number {
  const c = cmpNullsLast(effectiveRunningDays(a, nowMs), effectiveRunningDays(b, nowMs), true);
  if (c !== 0) return c;
  return (a.ad_id ?? "").localeCompare(b.ad_id ?? "");
}

export function runningLabel(days: number | null | undefined): string | null {
  if (days == null || !Number.isFinite(days)) return null;
  const n = Math.max(0, Math.floor(days));
  return n === 1 ? "Running 1 day" : `Running ${n} days`;
}

export function filterAndSortAds(
  ads: Ad[],
  sort: AdSort,
  type: AdTypeFilter,
  window: AdTimeWindow = "all",
  brandSlug: string | null = null
): Ad[] {
  const filtered = ads.filter((a) => {
    if (brandSlug && a.brand_slug !== brandSlug) return false;
    if (!matchesType(a, type)) return false;
    if (!matchesWindow(a, window)) return false;
    return true;
  });
  const out = filtered.slice();
  const now = Date.now();

  out.sort((a, b) => {
    if (sort === "recent") {
      const c = cmpNullsLast(startMs(a), startMs(b), true);
      return c !== 0 ? c : a.ad_id.localeCompare(b.ad_id);
    }
    if (sort === "oldest") {
      const c = cmpNullsLast(startMs(a), startMs(b), false);
      return c !== 0 ? c : a.ad_id.localeCompare(b.ad_id);
    }
    if (sort === "longest") return compareLongestRunning(a, b, now);
    // brand A–Z, then recent within brand
    const nameA = (a.page_name || a.brand_slug || "").toLowerCase();
    const nameB = (b.page_name || b.brand_slug || "").toLowerCase();
    const brandCmp = nameA.localeCompare(nameB);
    if (brandCmp !== 0) return brandCmp;
    const d = cmpNullsLast(startMs(a), startMs(b), true);
    return d !== 0 ? d : a.ad_id.localeCompare(b.ad_id);
  });

  return out;
}

/** Brand ad counts for sidebar, respecting current window + type filters. */
export function brandCounts(
  ads: Ad[],
  type: AdTypeFilter,
  window: AdTimeWindow
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const ad of ads) {
    if (!matchesType(ad, type)) continue;
    if (!matchesWindow(ad, window)) continue;
    counts[ad.brand_slug] = (counts[ad.brand_slug] ?? 0) + 1;
  }
  return counts;
}
