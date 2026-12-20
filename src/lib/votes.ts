import type { Ad } from "./types";

/** Persist map: voteKey → "up" | "down" */
export type VoteValue = "up" | "down";
export type VotesMap = Record<string, VoteValue>;

/** Feed = catalog (removed ads are already filtered on the server). Liked = upvotes only. */
export type VoteFilter = "feed" | "liked";

export const VOTES_STORAGE_KEY = "ad-archive-votes";
export const VOTES_EVENT = "ad-archive-votes-change";

/** Stable client key — brand_slug:ad_id so ids stay unique across brands. */
export function voteKey(brandSlug: string, adId: string): string {
  return `${brandSlug}:${adId}`;
}

export function voteKeyForAd(ad: Pick<Ad, "brand_slug" | "ad_id">): string {
  return voteKey(ad.brand_slug, ad.ad_id);
}

export function isVoteValue(v: unknown): v is VoteValue {
  return v === "up" || v === "down";
}

export function readVotes(): VotesMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(VOTES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: VotesMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === "string" && isVoteValue(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeVotes(votes: VotesMap): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(votes));
    window.dispatchEvent(
      new CustomEvent(VOTES_EVENT, { detail: votes })
    );
  } catch {
    /* private mode / quota */
  }
}

export function countVotes(
  votes: VotesMap,
  value: VoteValue
): number {
  let n = 0;
  for (const v of Object.values(votes)) {
    if (v === value) n += 1;
  }
  return n;
}

/**
 * Liked view keeps local upvotes. Feed shows the catalog as loaded.
 * Downvotes schedule a permanent removal. They are not a local archive.
 */
export function filterAdsByVote(
  ads: Ad[],
  votes: VotesMap,
  filter: VoteFilter
): Ad[] {
  if (filter === "liked") {
    return ads.filter((ad) => votes[voteKeyForAd(ad)] === "up");
  }
  return ads;
}
