import { isSafeAdKey, removedKey } from "./removals";

/** Ordered list the grid last showed, so detail prev/next matches that view. */
export const BROWSE_LIST_KEY = "ad-archive-browse-list";

const LANE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export type BrowseEntry = {
  lane: string;
  brand_slug: string;
  ad_id: string;
};

export type BrowseList = {
  entries: BrowseEntry[];
  returnHref: string;
};

export function adHref(entry: BrowseEntry): string {
  return `/ads/${entry.lane}/${entry.brand_slug}/${entry.ad_id}`;
}

export function isBrowseEntry(value: unknown): value is BrowseEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as BrowseEntry;
  return (
    typeof entry.lane === "string" &&
    LANE.test(entry.lane) &&
    isSafeAdKey(entry.brand_slug, entry.ad_id)
  );
}

/** Same-origin app path only. Anything else becomes the home feed. */
export function safeReturnHref(value: unknown): string {
  if (typeof value !== "string") return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  if (value.includes("\\") || value.includes("\0") || value.includes("?")) {
    return "/";
  }
  return value;
}

export function writeBrowseList(list: BrowseList): void {
  if (typeof window === "undefined") return;
  try {
    const entries = list.entries.filter(isBrowseEntry);
    sessionStorage.setItem(
      BROWSE_LIST_KEY,
      JSON.stringify({
        entries,
        returnHref: safeReturnHref(list.returnHref),
      })
    );
  } catch {
    /* private mode / quota */
  }
}

export function readBrowseList(): BrowseList | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(BROWSE_LIST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const entriesRaw = (parsed as { entries?: unknown }).entries;
    if (!Array.isArray(entriesRaw)) return null;
    return {
      entries: entriesRaw.filter(isBrowseEntry),
      returnHref: safeReturnHref(
        (parsed as { returnHref?: unknown }).returnHref
      ),
    };
  } catch {
    return null;
  }
}

/**
 * Next or previous ad in the stored list, skipping hidden keys.
 * Returns null when the current ad is not in the list or nothing remains
 * in that direction.
 */
export function neighborHref(
  list: BrowseList | null,
  current: { brand_slug: string; ad_id: string },
  dir: 1 | -1,
  hidden: Set<string>
): string | null {
  if (!list) return null;
  const idx = list.entries.findIndex(
    (entry) =>
      entry.brand_slug === current.brand_slug && entry.ad_id === current.ad_id
  );
  if (idx < 0) return null;
  for (let i = idx + dir; i >= 0 && i < list.entries.length; i += dir) {
    const entry = list.entries[i];
    if (hidden.has(removedKey(entry.brand_slug, entry.ad_id))) continue;
    return adHref(entry);
  }
  return null;
}

/** Where a downvote in the detail view should land. */
export function advanceHref(
  list: BrowseList | null,
  current: { brand_slug: string; ad_id: string },
  hidden: Set<string>,
  fallbackHref: string
): string {
  return (
    neighborHref(list, current, 1, hidden) ??
    neighborHref(list, current, -1, hidden) ??
    list?.returnHref ??
    safeReturnHref(fallbackHref)
  );
}
