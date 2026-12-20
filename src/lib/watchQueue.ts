import {
  BRAND_STORAGE_KEY,
  FILTERS_EVENT,
  SORT_STORAGE_KEY,
  TYPE_STORAGE_KEY,
  WINDOW_STORAGE_KEY,
  filterAndSortAds,
  isAdSort,
  isAdTimeWindow,
  isAdTypeFilter,
} from "./adFilters";
import { removedKey } from "./removals";
import type { Ad, AdSort, AdTimeWindow, AdTypeFilter } from "./types";
import { voteKeyForAd, type VotesMap } from "./votes";

export type WatchQueueMode = "unvoted" | "all" | "upvoted";

export type StoredBrowseFilters = {
  sort: AdSort;
  type: AdTypeFilter;
  window: AdTimeWindow;
  brand: string | null;
};

export const DEFAULT_BROWSE_FILTERS: StoredBrowseFilters = {
  sort: "recent",
  type: "all",
  window: "14d",
  brand: null,
};

export function isWatchQueueMode(value: unknown): value is WatchQueueMode {
  return value === "unvoted" || value === "all" || value === "upvoted";
}

export function readStoredBrowseFilters(): StoredBrowseFilters {
  if (typeof window === "undefined") return DEFAULT_BROWSE_FILTERS;
  try {
    const sort = localStorage.getItem(SORT_STORAGE_KEY);
    const type = localStorage.getItem(TYPE_STORAGE_KEY);
    const windowValue = localStorage.getItem(WINDOW_STORAGE_KEY);
    const brand = localStorage.getItem(BRAND_STORAGE_KEY);
    return {
      sort: isAdSort(sort) ? sort : "recent",
      type: isAdTypeFilter(type) ? type : "all",
      window: isAdTimeWindow(windowValue) ? windowValue : "14d",
      brand: brand && brand !== "all" ? brand : null,
    };
  } catch {
    return DEFAULT_BROWSE_FILTERS;
  }
}

export { FILTERS_EVENT };

function one(
  value: string | string[] | undefined
): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export type WatchInitial = {
  brand: string | null;
  window: AdTimeWindow | null;
  sort: AdSort | null;
  type: AdTypeFilter | null;
  queue: WatchQueueMode;
  hasBrandParam: boolean;
};

export function parseWatchParams(
  input: Record<string, string | string[] | undefined>
): WatchInitial {
  const brandRaw = one(input.brand);
  const windowRaw = one(input.window);
  const sortRaw = one(input.sort);
  const typeRaw = one(input.type);
  const queueRaw = one(input.queue);
  const brand =
    brandRaw && brandRaw !== "all" && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(brandRaw)
      ? brandRaw
      : null;
  return {
    brand,
    hasBrandParam: typeof brandRaw === "string",
    window: isAdTimeWindow(windowRaw) ? windowRaw : null,
    sort: isAdSort(sortRaw) ? sortRaw : null,
    type: isAdTypeFilter(typeRaw) ? typeRaw : null,
    queue: isWatchQueueMode(queueRaw) ? queueRaw : "unvoted",
  };
}

export function watchHref(filters: StoredBrowseFilters): string {
  const params = new URLSearchParams();
  params.set("brand", filters.brand ?? "all");
  params.set("window", filters.window);
  params.set("sort", filters.sort);
  if (filters.type !== "all") params.set("type", filters.type);
  params.set("queue", "unvoted");
  return `/ads/creative-swipe/watch?${params.toString()}`;
}

export function buildWatchQueue(
  ads: Ad[],
  opts: {
    sort: AdSort;
    type: AdTypeFilter;
    window: AdTimeWindow;
    brandSlug: string | null;
    votes: VotesMap;
    hidden: Set<string>;
    mode: WatchQueueMode;
  }
): Ad[] {
  const filtered = filterAndSortAds(
    ads,
    opts.sort,
    opts.type,
    opts.window,
    opts.brandSlug
  ).filter((ad) => !opts.hidden.has(removedKey(ad.brand_slug, ad.ad_id)));
  if (opts.mode === "upvoted") {
    return filtered.filter((ad) => opts.votes[voteKeyForAd(ad)] === "up");
  }
  if (opts.mode === "unvoted") {
    return filtered.filter((ad) => opts.votes[voteKeyForAd(ad)] !== "up");
  }
  return filtered;
}

export function watchContextLabel(
  filters: Pick<StoredBrowseFilters, "window" | "brand">,
  brandName: string | null
): string {
  const span = filters.window === "14d" ? "Last 14 days" : "All time";
  return `${span} · ${brandName ?? "All brands"}`;
}
