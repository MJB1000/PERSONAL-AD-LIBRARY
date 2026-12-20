"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Ad, AdSort, AdTimeWindow, AdTypeFilter, Brand } from "@/lib/types";
import {
  SORT_OPTIONS,
  TYPE_OPTIONS,
  WINDOW_OPTIONS,
  SORT_STORAGE_KEY,
  TYPE_STORAGE_KEY,
  WINDOW_STORAGE_KEY,
  BRAND_STORAGE_KEY,
  filterAndSortAds,
  brandCounts,
  isAdSort,
  isAdTypeFilter,
  isAdTimeWindow,
  presentTypes,
  publishBrowseFilters,
} from "@/lib/adFilters";
import { filterAdsByVote, type VoteFilter } from "@/lib/votes";

type LibraryView = VoteFilter | "downvoted";
import { removedKey } from "@/lib/removals";
import { writeBrowseList } from "@/lib/browseList";
import {
  REMOVAL_EVENT,
  readCommittedRemovalKeys,
  type RemovalEventDetail,
} from "@/lib/removalClient";
import { removalHiddenKeys } from "@/lib/removalQueue";
import type { DownvoteSource, DownvotedAdView } from "@/lib/downvotes";
import { useAdVotes } from "@/hooks/useAdVotes";
import { AdGrid } from "@/components/AdGrid";
import { BrandSidebar } from "@/components/BrandSidebar";
import { DownvoteSync } from "@/components/DownvoteSync";
import { DownvotedList } from "@/components/DownvotedList";

type Props = {
  ads: Ad[];
  emptyMessage?: string;
  navBrands?: Brand[];
  /**
   * filter = home (in-place brand filter + localStorage).
   * navigate = brand page (sidebar links to routes).
   * none = no brand sidebar.
   */
  brandMode?: "filter" | "navigate" | "none";
  /** On brand pages: the route brand slug. */
  routeBrandSlug?: string | null;
  downvotedAds?: DownvotedAdView[];
  downvotedSource?: DownvoteSource;
};

export function AdBrowser({
  ads,
  emptyMessage = "No ads match these filters.",
  navBrands,
  brandMode = "none",
  routeBrandSlug = null,
  downvotedAds = [],
  downvotedSource = "missing",
}: Props) {
  const [sort, setSort] = useState<AdSort>("recent");
  const [type, setType] = useState<AdTypeFilter>("all");
  const [timeWindow, setTimeWindow] = useState<AdTimeWindow>("14d");
  const [brandSlug, setBrandSlug] = useState<string | null>(null);
  const [voteFilter, setVoteFilter] = useState<LibraryView>("feed");
  const [hydrated, setHydrated] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());

  const { votes, hydrated: votesHydrated, upvoteCount } = useAdVotes();
  const router = useRouter();
  const refreshTimer = useRef<number | null>(null);

  const scheduleCatalogRefresh = useCallback(() => {
    if (refreshTimer.current != null) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      const y = window.scrollY;
      router.refresh();
      const restore = () => {
        if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
      };
      requestAnimationFrame(restore);
      window.setTimeout(restore, 50);
      window.setTimeout(restore, 300);
    }, 800);
  }, [router]);

  useEffect(() => {
    setHidden(removalHiddenKeys());
    const onRemoval = (event: Event) => {
      const detail = (event as CustomEvent<RemovalEventDetail>).detail;
      if (!detail?.brandSlug || !detail.adId) return;
      const key = removedKey(detail.brandSlug, detail.adId);
      setHidden((prev) => {
        const next = new Set(prev);
        if (detail.phase === "rollback") {
          if (!readCommittedRemovalKeys().has(key)) next.delete(key);
        } else {
          next.add(key);
        }
        return next;
      });
      if (detail.phase === "committed") scheduleCatalogRefresh();
    };
    window.addEventListener(REMOVAL_EVENT, onRemoval);
    return () => {
      window.removeEventListener(REMOVAL_EVENT, onRemoval);
      if (refreshTimer.current != null) window.clearTimeout(refreshTimer.current);
    };
  }, [scheduleCatalogRefresh]);

  useEffect(() => {
    try {
      const s = localStorage.getItem(SORT_STORAGE_KEY);
      const t = localStorage.getItem(TYPE_STORAGE_KEY);
      const w = localStorage.getItem(WINDOW_STORAGE_KEY);
      if (isAdSort(s)) setSort(s);
      if (isAdTypeFilter(t)) setType(t);
      if (isAdTimeWindow(w)) setTimeWindow(w);
      if (brandMode === "filter") {
        const b = localStorage.getItem(BRAND_STORAGE_KEY);
        if (b && b !== "all") setBrandSlug(b);
      }
    } catch {
      /* private mode / blocked storage */
    }
    setHydrated(true);
  }, [brandMode]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(SORT_STORAGE_KEY, sort);
      publishBrowseFilters();
    } catch {
      /* ignore */
    }
  }, [sort, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(TYPE_STORAGE_KEY, type);
      publishBrowseFilters();
    } catch {
      /* ignore */
    }
  }, [type, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(WINDOW_STORAGE_KEY, timeWindow);
      publishBrowseFilters();
    } catch {
      /* ignore */
    }
  }, [timeWindow, hydrated]);

  useEffect(() => {
    if (!hydrated || brandMode !== "filter") return;
    try {
      localStorage.setItem(BRAND_STORAGE_KEY, brandSlug ?? "all");
      publishBrowseFilters();
    } catch {
      /* ignore */
    }
  }, [brandSlug, hydrated, brandMode]);

  const visibleCatalog = useMemo(
    () => ads.filter((ad) => !hidden.has(removedKey(ad.brand_slug, ad.ad_id))),
    [ads, hidden]
  );

  const voteScopedAds = useMemo(() => {
    if (!votesHydrated || voteFilter === "downvoted") return visibleCatalog;
    return filterAdsByVote(visibleCatalog, votes, voteFilter);
  }, [visibleCatalog, votes, voteFilter, votesHydrated]);

  const typesInSet = useMemo(
    () => presentTypes(voteScopedAds),
    [voteScopedAds]
  );

  useEffect(() => {
    if (!hydrated) return;
    if (type !== "all" && !typesInSet.includes(type)) {
      setType("all");
    }
  }, [hydrated, type, typesInSet]);

  const effectiveBrand =
    brandMode === "navigate" ? routeBrandSlug : brandSlug;

  const visible = useMemo(
    () =>
      filterAndSortAds(
        voteScopedAds,
        sort,
        type,
        timeWindow,
        effectiveBrand
      ),
    [voteScopedAds, sort, type, timeWindow, effectiveBrand]
  );

  const counts = useMemo(
    () => brandCounts(voteScopedAds, type, timeWindow),
    [voteScopedAds, type, timeWindow]
  );

  const scopedAllCount = useMemo(
    () => filterAndSortAds(voteScopedAds, sort, type, timeWindow, null).length,
    [voteScopedAds, sort, type, timeWindow]
  );

  useEffect(() => {
    if (!hydrated) return;
    const returnHref =
      brandMode === "navigate" && routeBrandSlug
        ? `/ads/creative-swipe/${routeBrandSlug}`
        : "/";
    writeBrowseList({
      entries: visible.map((ad) => ({
        lane: ad.lane,
        brand_slug: ad.brand_slug,
        ad_id: ad.ad_id,
      })),
      returnHref,
    });
  }, [hydrated, visible, brandMode, routeBrandSlug]);

  const typeChips = TYPE_OPTIONS.filter((o) => typesInSet.includes(o.value));

  const showSidebar =
    brandMode !== "none" && navBrands && navBrands.length > 0;

  const activeSidebarSlug =
    brandMode === "navigate" ? routeBrandSlug : brandSlug;

  const emptyCopy =
    voteFilter === "liked"
      ? "No upvoted ads yet. Tap Up on an ad you want to keep."
      : emptyMessage;

  const filtersBar = (
    <div className="sticky top-[3.6rem] z-30 -mx-4 space-y-2.5 border-b border-white/5 bg-ink-900/90 px-4 py-2.5 backdrop-blur-md">
      <div className="flex items-center gap-2">
        <label
          htmlFor="ad-sort"
          className="shrink-0 text-[11px] font-medium uppercase tracking-wider text-ink-300"
        >
          Sort
        </label>
        <select
          id="ad-sort"
          value={sort}
          onChange={(e) => {
            const v = e.target.value;
            if (isAdSort(v)) setSort(v);
          }}
          className="tap min-h-10 flex-1 rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-medium text-ink-50 outline-none focus:border-accent/60"
        >
          {SORT_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="shrink-0 text-xs tabular-nums text-ink-300">
          {visible.length}
          {visible.length !== voteScopedAds.length ? (
            <span className="text-ink-400"> of {voteScopedAds.length}</span>
          ) : null}
        </span>
      </div>

      {/* Vote views: Feed / Liked. Downvote deletes; it does not archive. */}
      <div className="-mx-1 overflow-x-auto px-1">
        <div
          className="flex w-max gap-1.5"
          role="group"
          aria-label="Vote view"
        >
          <VoteViewChip
            active={voteFilter === "feed"}
            onClick={() => setVoteFilter("feed")}
            label="Feed"
          />
          <VoteViewChip
            active={voteFilter === "liked"}
            onClick={() => setVoteFilter("liked")}
            label="Liked"
            count={votesHydrated ? upvoteCount : undefined}
            tone="liked"
          />
          <VoteViewChip
            active={voteFilter === "downvoted"}
            onClick={() => setVoteFilter("downvoted")}
            label="Downvoted"
            count={downvotedAds.length}
            tone="down"
          />
        </div>
      </div>
      <p className="px-1 text-[11px] leading-snug text-ink-300">
        Downvote moves an ad to Downvoted. Undo for 5 seconds. It is deleted
        for everyone after 24 hours.
      </p>

      <div className="flex gap-1.5" role="group" aria-label="Time window">
        {WINDOW_OPTIONS.map((o) => {
          const active = timeWindow === o.value;
          return (
            <button
              key={o.value}
              type="button"
              onClick={() => setTimeWindow(o.value)}
              className={`tap inline-flex flex-1 items-center justify-center rounded-full px-3 text-sm font-medium transition ${
                active
                  ? "bg-accent text-white shadow-lg shadow-accent/25"
                  : "border border-white/10 bg-ink-700 text-ink-100 active:bg-ink-600"
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>

      <div className="-mx-1 overflow-x-auto px-1">
        <div
          className="flex w-max gap-1.5"
          role="group"
          aria-label="Creative type"
        >
          {typeChips.map((o) => {
            const active = type === o.value;
            return (
              <button
                key={o.value}
                type="button"
                onClick={() => setType(o.value)}
                className={`tap inline-flex shrink-0 items-center rounded-full px-3 text-sm font-medium transition ${
                  active
                    ? "bg-accent text-white shadow-lg shadow-accent/25"
                    : "border border-white/10 bg-ink-700 text-ink-100 active:bg-ink-600"
                }`}
              >
                {o.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  const grid = (
    <>
      {filtersBar}
      {voteFilter === "downvoted" ? (
        <DownvotedList
          serverAds={
            effectiveBrand
              ? downvotedAds.filter((ad) => ad.brand_slug === effectiveBrand)
              : downvotedAds
          }
          feedAds={ads}
        />
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/12 bg-ink-800/50 px-5 py-10 text-center">
          <p className="text-sm text-ink-200">{emptyCopy}</p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {voteFilter !== "feed" ? (
              <button
                type="button"
                onClick={() => setVoteFilter("feed")}
                className="tap inline-flex rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-medium text-ink-100"
              >
                Back to feed
              </button>
            ) : null}
            {type !== "all" ? (
              <button
                type="button"
                onClick={() => setType("all")}
                className="tap inline-flex rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-medium text-ink-100"
              >
                Clear type filter
              </button>
            ) : null}
            {timeWindow !== "all" ? (
              <button
                type="button"
                onClick={() => setTimeWindow("all")}
                className="tap inline-flex rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-medium text-ink-100"
              >
                Show all time
              </button>
            ) : null}
            {brandMode === "filter" && brandSlug ? (
              <button
                type="button"
                onClick={() => setBrandSlug(null)}
                className="tap inline-flex rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-medium text-ink-100"
              >
                All brands
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <AdGrid ads={visible} showRunning={sort === "longest"} />
      )}
    </>
  );

  const sync = (
    <DownvoteSync
      source={downvotedSource}
      server={downvotedAds.map((ad) => ({
        brand_slug: ad.brand_slug,
        ad_id: ad.ad_id,
        downvoted_at: ad.downvoted_at,
      }))}
    />
  );

  if (!showSidebar) {
    return (
      <div className="space-y-3">
        {sync}
        {grid}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-start md:gap-5">
      {sync}
      <BrandSidebar
        navBrands={navBrands!}
        counts={counts}
        activeSlug={activeSidebarSlug}
        mode={brandMode === "navigate" ? "navigate" : "filter"}
        onSelect={brandMode === "filter" ? setBrandSlug : undefined}
        allCount={scopedAllCount}
      />
      <div className="min-w-0 flex-1 space-y-3">{grid}</div>
    </div>
  );
}

function VoteViewChip({
  active,
  onClick,
  label,
  count,
  tone,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count?: number;
  tone?: "liked" | "down";
}) {
  const activeCls =
    tone === "liked"
      ? "bg-emerald-500/90 text-white shadow-lg shadow-emerald-500/25"
      : tone === "down"
        ? "bg-rose-500/90 text-white shadow-lg shadow-rose-500/25"
        : "bg-accent text-white shadow-lg shadow-accent/25";
  const idle =
    "border border-white/10 bg-ink-700 text-ink-100 active:bg-ink-600";

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`tap inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition ${
        active ? activeCls : idle
      }`}
    >
      <span>{label}</span>
      {typeof count === "number" ? (
        <span className="rounded-full bg-black/25 px-1.5 py-0.5 text-[10px] tabular-nums">
          {count}
        </span>
      ) : null}
    </button>
  );
}
