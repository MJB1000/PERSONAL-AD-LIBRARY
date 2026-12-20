"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Ad } from "@/lib/types";
import { REMOVAL_EVENT, readCommittedRemovalKeys, type RemovalEventDetail } from "@/lib/removalClient";
import { removalHiddenKeys } from "@/lib/removalQueue";
import { removedKey } from "@/lib/removals";
import { useAdVotes } from "@/hooks/useAdVotes";
import {
  FILTERS_EVENT,
  buildWatchQueue,
  readStoredBrowseFilters,
  watchContextLabel,
  watchHref,
  type StoredBrowseFilters,
  DEFAULT_BROWSE_FILTERS,
} from "@/lib/watchQueue";

type Props = {
  ads: Ad[];
  /** Brand page locks the queue to that brand. Home reads the sidebar filter. */
  lockedBrand?: string | null;
  lockedBrandName?: string | null;
};

export function WatchEntry({
  ads,
  lockedBrand,
  lockedBrandName = null,
}: Props) {
  const [filters, setFilters] = useState<StoredBrowseFilters>(DEFAULT_BROWSE_FILTERS);
  const [ready, setReady] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const { votes, hydrated } = useAdVotes();

  useEffect(() => {
    const read = () => setFilters(readStoredBrowseFilters());
    read();
    setHidden(removalHiddenKeys());
    setReady(true);
    const onFilters = () => read();
    const onHidden = (event: Event) => {
      const detail = (event as CustomEvent<RemovalEventDetail>).detail;
      setHidden(() => {
        const next = removalHiddenKeys();
        if (!detail?.brandSlug || !detail.adId) return next;
        const key = removedKey(detail.brandSlug, detail.adId);
        if (detail.phase === "rollback") {
          if (!readCommittedRemovalKeys().has(key)) next.delete(key);
        } else {
          next.add(key);
        }
        return next;
      });
    };
    window.addEventListener(FILTERS_EVENT, onFilters);
    window.addEventListener("storage", onFilters);
    window.addEventListener(REMOVAL_EVENT, onHidden);
    return () => {
      window.removeEventListener(FILTERS_EVENT, onFilters);
      window.removeEventListener("storage", onFilters);
      window.removeEventListener(REMOVAL_EVENT, onHidden);
    };
  }, []);

  const effective: StoredBrowseFilters = lockedBrand
    ? { ...filters, brand: lockedBrand }
    : filters;

  const queue = useMemo(
    () =>
      buildWatchQueue(ads, {
        sort: effective.sort,
        type: effective.type,
        window: effective.window,
        brandSlug: effective.brand,
        votes,
        hidden,
        mode: "unvoted",
      }),
    [ads, effective.brand, effective.sort, effective.type, effective.window, votes, hidden]
  );

  const brandName =
    lockedBrandName ??
    (effective.brand
      ? ads.find((ad) => ad.brand_slug === effective.brand)?.page_name ?? effective.brand
      : null);

  const href = watchHref(effective);
  const showCount = ready && hydrated;

  return (
    <section
      aria-label="Watch mode"
      className="relative overflow-hidden rounded-3xl border border-accent/30 bg-ink-800/90 shadow-xl shadow-accent/10"
    >
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgba(124,106,245,0.28),transparent_55%)]"
        aria-hidden
      />
      <div className="relative space-y-4 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent-soft">
              Watch
            </p>
            <h2 className="mt-1 text-2xl font-semibold tracking-tight text-white">
              Review ads one by one
            </h2>
            <p className="mt-1 text-sm leading-snug text-ink-100">
              {showCount ? watchContextLabel(effective, brandName) : "Loading the queue"}
              {effective.type !== "all" ? ` · ${effective.type}` : ""}
            </p>
          </div>
          <p className="shrink-0 text-right">
            <span className="block text-4xl font-semibold tabular-nums leading-none text-white">
              {showCount ? queue.length : "–"}
            </span>
            <span className="mt-1 block text-xs text-ink-200">to watch</span>
          </p>
        </div>
        <p className="text-sm leading-relaxed text-ink-100">
          Big buttons, autoplay, and a swipe. Upvote keeps it. Downvote parks it
          for 24 hours, with undo.
        </p>
        <Link
          href={href}
          className="pressable tap inline-flex !min-h-14 w-full items-center justify-center rounded-2xl bg-accent px-4 text-base font-semibold text-white shadow-lg shadow-accent/30"
        >
          {showCount && queue.length === 0 ? "Open Watch" : "Start"}
        </Link>
      </div>
    </section>
  );
}
