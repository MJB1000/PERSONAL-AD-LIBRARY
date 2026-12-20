"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Ad, VoteOrder } from "@/lib/types";
import { isVoteCaughtUp, MAX_VOTE_EXCLUDES } from "@/lib/catalogQuery";
import {
  emptyInsightQuery,
  filtersToQuery,
  hasAnyInsightFilter,
  type InsightFacets,
  type InsightQuery,
} from "@/lib/insightFilters";
import { AdropButton, TagChips, TranscriptNote, applyTagFilter } from "./InsightBits";
import { FilterBar } from "./FilterBar";
import { runningLabel } from "@/lib/adFilters";
import { formatDate } from "@/lib/media";
import { removedKey } from "@/lib/removals";
import { haptic } from "@/lib/haptics";
import { viewerJson } from "@/lib/viewerFetch";
import { LIKES_EVENT, getLikeSnapshot } from "@/lib/likeClient";
import { useLikeSync } from "@/hooks/useLikeSync";
import { useMutePreference } from "@/hooks/useMutePreference";
import {
  REMOVAL_EVENT,
  type RemovalEventDetail,
} from "@/lib/removalClient";
import {
  removalHiddenKeys,
  scheduleRemoval,
  undoLatest,
} from "@/lib/removalQueue";
import { CreativeStage, PreloadUpcoming } from "./CreativeStage";
import { SizeBadge, VariantSwitch, groupIsLiked } from "./VariantControls";

type QueueResponse = {
  ads: Ad[];
  total: number;
  nextCursor: string | null;
  facets?: InsightFacets;
};

type BrandRow = {
  slug: string;
  name: string;
  count: number;
};

type LastVote = { kind: "up" | "down"; ad: Ad };

/** Floor for the creative. Short windows scroll; the media does not shrink under this. */
const VOTE_MEDIA_FRAME = "min(55vh, 520px)";

type Props = {
  brand: string | null;
  onBrand: (slug: string | null) => void;
  filters?: InsightQuery;
  onFilters?: (patch: Record<string, string | null>) => void;
  onClearFilters?: () => void;
};

export function VoteScreen({ brand, onBrand, filters = emptyInsightQuery(), onFilters = () => {}, onClearFilters }: Props) {
  const likes = useLikeSync();
  const { muted, toggleMute } = useMutePreference();
  const [pages, setPages] = useState<Ad[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [adjust, setAdjust] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [settled, setSettled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [picker, setPicker] = useState(false);
  const [order, setOrder] = useState<VoteOrder>("default");
  const [brands, setBrands] = useState<BrandRow[] | null>(null);
  const [facets, setFacets] = useState<InsightFacets | null>(null);
  const [undoUp, setUndoUp] = useState<LastVote | null>(null);
  const [playing, setPlaying] = useState<Ad | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pausedByUser = useRef(false);
  const requestId = useRef(0);
  const prefetched = useRef<string | null>(null);
  const excludesRef = useRef<string[]>([]);
  const startedQueue = useRef<string | null>(null);
  const held = useRef(new Map<string, Ad>());

  const load = useCallback(
    async (cursor: string | null, replace: boolean) => {
      const id = replace ? ++requestId.current : requestId.current;
      if (replace) {
        setLoading(true);
        setError(null);
      }
      try {
        if (replace) {
          const keys = new Set<string>();
          for (const like of getLikeSnapshot().likes) {
            keys.add(removedKey(like.brand_slug, like.ad_id));
          }
          for (const key of removalHiddenKeys()) keys.add(key);
          excludesRef.current = [...keys].slice(0, MAX_VOTE_EXCLUDES);
        }
        const params = new URLSearchParams();
        params.set("limit", "4");
        if (brand) params.set("brand", brand);
        const extra = filtersToQuery({ ...filters, brand: null });
        if (extra) {
          new URLSearchParams(extra).forEach((value, key) => params.set(key, value));
        }
        if (order === "longest") params.set("order", "longest");
        if (cursor) params.set("cursor", cursor);
        for (const key of excludesRef.current) params.append("exclude", key);
        const data = await viewerJson<QueueResponse>(`/api/ads/queue?${params.toString()}`);
        if (id !== requestId.current) return;
        setPages((prev) => {
          const merged = replace ? data.ads : [...prev, ...data.ads];
          const seen = new Set<string>();
          return merged.filter((ad) => {
            const key = removedKey(ad.brand_slug, ad.ad_id);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        });
        setNextCursor(data.nextCursor);
        if (replace) {
          setTotal(data.total);
          setFacets(data.facets ?? null);
          setAdjust(0);
          setIndex(0);
          setSettled(true);
          prefetched.current = null;
        }
      } catch {
        if (id === requestId.current) {
          setError(replace ? "Couldn't load new ads." : "Couldn't load more.");
        }
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [brand, filters, order]
  );

  useEffect(() => {
    setHidden(removalHiddenKeys());
    const onHidden = (event: Event) => {
      const detail = (event as CustomEvent<RemovalEventDetail>).detail;
      setHidden(() => removalHiddenKeys());
      if (!detail?.brandSlug || !detail.adId) return;
      const key = removedKey(detail.brandSlug, detail.adId);
      if (detail.phase === "rollback") {
        const ad = held.current.get(key);
        if (ad) {
          setPages((prev) => {
            if (prev.some((item) => removedKey(item.brand_slug, item.ad_id) === key)) {
              return prev;
            }
            return [ad, ...prev];
          });
          setIndex(0);
          setAdjust((n) => n + 1);
          held.current.delete(key);
        }
      }
    };
    window.addEventListener(REMOVAL_EVENT, onHidden);
    return () => window.removeEventListener(REMOVAL_EVENT, onHidden);
  }, []);

  const queueKey = `${brand ?? ""}|${order}|${filters.q}|${filters.format ?? ""}|${filters.from ?? ""}|${filters.to ?? ""}|${filters.hooks.join(",")}|${filters.angles.join(",")}|${filters.offers.join(",")}`;
  useLayoutEffect(() => {
    // The likes snapshot is one mutable object. Publishing it through setState
    // is a no-op, so an effect that waits for `likes.ready` to change never
    // runs again and /api/ads/queue is never requested. The likes event still
    // fires. Layout, so a queue that is already ready starts before paint.
    const start = () => {
      if (startedQueue.current === queueKey || !getLikeSnapshot().ready) return;
      startedQueue.current = queueKey;
      setPages([]);
      setTotal(null);
      setNextCursor(null);
      setSettled(false);
      void load(null, true);
    };
    start();
    window.addEventListener(LIKES_EVENT, start);
    return () => window.removeEventListener(LIKES_EVENT, start);
  }, [load, queueKey]);

  const visible = useMemo(
    () =>
      pages.filter((ad) => {
        const key = removedKey(ad.brand_slug, ad.ad_id);
        if (hidden.has(key)) return false;
        if (groupIsLiked(likes.isLiked, ad)) return false;
        return true;
      }),
    [pages, hidden, likes]
  );

  useEffect(() => {
    if (index > visible.length) setIndex(visible.length);
  }, [index, visible.length]);

  useEffect(() => {
    if (!likes.ready || loading || !nextCursor) return;
    if (prefetched.current === nextCursor) return;
    if (visible.length - index > 2) return;
    prefetched.current = nextCursor;
    void load(nextCursor, false);
  }, [likes.ready, loading, nextCursor, visible.length, index, load]);

  const ad = visible[index] ?? null;
  const shown =
    playing &&
    ad &&
    (ad.variants ?? []).some((variant) => variant.ad_id === playing.ad_id)
      ? playing
      : ad;
  const left = total == null ? null : Math.max(0, total + adjust);
  const caughtUp = isVoteCaughtUp({
    ready: likes.ready,
    settled,
    loading,
    error: Boolean(error),
    hasMore: Boolean(nextCursor),
    visible: visible.length,
    remaining: left,
  });

  useEffect(() => {
    setExpanded(false);
    setPlaying(null);
    pausedByUser.current = false;
  }, [ad?.brand_slug, ad?.ad_id]);

  useEffect(() => {
    if (!undoUp) return;
    const timer = window.setTimeout(() => setUndoUp(null), 5000);
    return () => window.clearTimeout(timer);
  }, [undoUp]);

  const go = useCallback(
    (delta: number) => {
      setIndex((current) => {
        const next = current + delta;
        if (next < 0) return 0;
        if (next > visible.length) return visible.length;
        return next;
      });
    },
    [visible.length]
  );

  const upvoteCurrent = useCallback(() => {
    if (!ad) return;
    haptic(12);
    likes.like(ad.brand_slug, ad.ad_id);
    setAdjust((n) => n - 1);
    setUndoUp({ kind: "up", ad });
  }, [ad, likes]);

  const downvoteCurrent = useCallback(() => {
    if (!ad) return;
    haptic(18);
    const key = removedKey(ad.brand_slug, ad.ad_id);
    held.current.set(key, ad);
    scheduleRemoval(ad.brand_slug, ad.ad_id);
    setAdjust((n) => n - 1);
    setUndoUp(null);
  }, [ad]);

  const undoUpvote = useCallback(
    (voted: Ad) => {
      likes.unlike(voted.brand_slug, voted.ad_id);
      setAdjust((n) => n + 1);
      setUndoUp(null);
      const key = removedKey(voted.brand_slug, voted.ad_id);
      const next = pages.filter((item) => {
        const itemKey = removedKey(item.brand_slug, item.ad_id);
        if (hidden.has(itemKey)) return false;
        if (itemKey === key) return true;
        return !likes.isLiked(item.brand_slug, item.ad_id);
      });
      const at = next.findIndex((item) => removedKey(item.brand_slug, item.ad_id) === key);
      setIndex(at < 0 ? 0 : at);
    },
    [hidden, likes, pages]
  );

  const brandName =
    brands?.find((item) => item.slug === brand)?.name ?? brand;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (picker) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
          return;
        }
      }
      const key = event.key;
      if (key === "Escape") {
        if (brand) {
          event.preventDefault();
          onBrand(null);
        }
        return;
      }
      if (key === " " || key === "Spacebar") {
        if (target instanceof HTMLElement && (target.tagName === "BUTTON" || target.tagName === "A")) {
          return;
        }
        event.preventDefault();
        const el = videoRef.current;
        if (!el) return;
        if (el.paused) {
          pausedByUser.current = false;
          void el.play().catch(() => {});
        } else {
          pausedByUser.current = true;
          el.pause();
        }
        return;
      }
      if (event.repeat) return;
      if (key === "d" || key === "D" || key === "Delete") {
        event.preventDefault();
        downvoteCurrent();
        return;
      }
      if (key === "u" || key === "U") {
        event.preventDefault();
        upvoteCurrent();
        return;
      }
      if (key === "z" || key === "Z") {
        event.preventDefault();
        if (undoLatest()) return;
        if (undoUp) undoUpvote(undoUp.ad);
        return;
      }
      if (key === "m" || key === "M") {
        event.preventDefault();
        toggleMute();
        return;
      }
      if (key === "ArrowRight" || key === "ArrowDown") {
        event.preventDefault();
        go(1);
        return;
      }
      if (key === "ArrowLeft" || key === "ArrowUp") {
        event.preventDefault();
        go(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [brand, downvoteCurrent, go, onBrand, picker, toggleMute, undoUp, undoUpvote, upvoteCurrent]);

  useEffect(() => {
    if (brands) return;
    let cancel = false;
    void viewerJson<{ brands?: BrandRow[] }>("/api/ads/brands")
      .then((data) => {
        if (!cancel) setBrands((data.brands ?? []).filter((item) => item.count > 0));
      })
      .catch(() => {
        if (!cancel) setBrands([]);
      });
    return () => {
      cancel = true;
    };
  }, [brands]);

  async function openPicker() {
    setPicker(true);
  }

  const upcoming = visible.slice(index + 1, index + 3);
  const running = order === "longest" ? runningLabel(shown?.running_days ?? ad?.running_days) : null;
  const filtering = hasAnyInsightFilter({ ...filters, brand });

  return (
      <div className="flex flex-col">
      <div className="px-3 pt-1">
      <FilterBar
        variant="vote"
        filters={{ ...filters, brand }}
        count={left}
        facets={facets}
        onChange={onFilters}
        onClear={onClearFilters ?? (() => onBrand(null))}
      />
      </div>
      <header className="flex items-center gap-2 px-3 pb-1">
        <p className="min-w-0 flex-1 text-xs font-semibold tabular-nums text-ink-100" aria-live="polite">
          {left == null ? "New ads" : left === 1 ? "1 new left" : `${left} new left`}
        </p>
        <button
          type="button"
          onClick={() => void openPicker()}
          className="pressable inline-flex h-7 max-w-[46%] items-center justify-center truncate rounded-full border border-white/10 bg-ink-700 px-2.5 text-xs font-medium text-ink-50"
        >
          {brand ? brandName : "All brands"}
        </button>
      </header>

      <div className="flex flex-col">
        {!likes.ready || (loading && pages.length === 0) ? (
          <div className="flex flex-col gap-3 px-3" aria-hidden>
            <div className="skeleton rounded-2xl" style={{ height: VOTE_MEDIA_FRAME }} />
            <div className="skeleton h-4 w-2/3 rounded" />
            <div className="skeleton h-4 w-full rounded" />
          </div>
        ) : error && pages.length === 0 ? (
          <div className="flex min-h-[50vh] flex-col items-center justify-center px-8 text-center">
            <p className="text-lg font-semibold text-white">{error}</p>
            <button
              type="button"
              onClick={() => void load(null, true)}
              className="pressable tap mt-4 inline-flex items-center justify-center rounded-2xl bg-accent px-4 text-sm font-semibold text-white"
            >
              Retry
            </button>
          </div>
        ) : !ad ? (
          error ? (
            <div className="flex min-h-[50vh] flex-col items-center justify-center px-8 text-center">
              <p className="text-lg font-semibold text-white">{error}</p>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  if (nextCursor) prefetched.current = nextCursor;
                  void load(nextCursor, !nextCursor);
                }}
                className="pressable tap mt-4 inline-flex items-center justify-center rounded-2xl bg-accent px-4 text-sm font-semibold text-white"
              >
                Retry
              </button>
            </div>
          ) : nextCursor || loading || !settled ? (
            <div className="flex flex-col gap-3 px-3" aria-hidden>
              <div className="skeleton rounded-2xl" style={{ height: VOTE_MEDIA_FRAME }} />
              <div className="skeleton h-4 w-2/3 rounded" />
            </div>
          ) : filtering && left === 0 ? (
            <div className="flex min-h-[50vh] flex-col items-center justify-center px-8 text-center">
              <p className="text-2xl font-semibold text-white">No ads match</p>
              <p className="mt-2 max-w-xs text-sm leading-relaxed text-ink-200">
                Nothing in the vote queue fits these filters.
              </p>
              <button
                type="button"
                onClick={onClearFilters ?? (() => onBrand(null))}
                className="pressable tap mt-5 inline-flex items-center justify-center rounded-2xl bg-accent px-4 text-sm font-semibold text-white"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="flex min-h-[50vh] flex-col items-center justify-center px-8 text-center">
              <p className="text-2xl font-semibold text-white">
                {caughtUp ? "All caught up" : "That's the last one"}
              </p>
              <p className="mt-2 max-w-xs text-sm leading-relaxed text-ink-200">
                {caughtUp
                  ? brand
                    ? `No new ads for ${brandName}.`
                    : "Every new ad has a vote."
                  : "You've seen the new ads in this queue."}
              </p>
              <div className="mt-5 flex w-full max-w-xs flex-col gap-2">
                {!caughtUp ? (
                  <button
                    type="button"
                    onClick={() => setIndex(0)}
                    className="pressable tap inline-flex items-center justify-center rounded-2xl border border-white/10 bg-ink-700 text-sm font-semibold text-white"
                  >
                    Back to the first
                  </button>
                ) : null}
                {brand ? (
                  <button
                    type="button"
                    onClick={() => onBrand(null)}
                    className="pressable tap inline-flex items-center justify-center rounded-2xl bg-accent text-sm font-semibold text-white"
                  >
                    Show all brands
                  </button>
                ) : null}
              </div>
            </div>
          )
        ) : (
          <>
            <div className="relative shrink-0">
              <CreativeStage
                frameHeight={VOTE_MEDIA_FRAME}
                ad={shown}
                muted={muted}
                onToggleMute={toggleMute}
                videoRef={videoRef}
                pausedByUser={pausedByUser}
                onPrev={() => go(-1)}
                onNext={() => go(1)}
              />
              <SizeBadge extra={Math.max(0, (ad.variant_count ?? 1) - 1)} />
            </div>
            <VariantSwitch
              ad={ad}
              activeId={shown.ad_id}
              onPick={(adId) => {
                if (adId === ad.ad_id) {
                  setPlaying(null);
                  return;
                }
                void viewerJson<{ ad: Ad }>(
                  `/api/ads/one?brand=${encodeURIComponent(ad.brand_slug)}&id=${encodeURIComponent(adId)}`
                )
                  .then((data) => setPlaying(data.ad))
                  .catch(() => setPlaying(null));
              }}
            />
            <div className="shrink-0 space-y-1 px-4 pt-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="truncate text-base font-semibold text-white">{ad.page_name}</p>
                <p className="shrink-0 text-right text-sm text-ink-200">
                  {formatDate(ad.start_date)}
                  {running ? (
                    <span className="mt-0.5 block text-xs font-medium text-ink-100">{running}</span>
                  ) : null}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExpanded((open) => !open)}
                className="w-full text-left"
                aria-expanded={expanded}
              >
                <p
                  className={`text-[15px] leading-relaxed text-ink-50 ${expanded ? "max-h-28 overflow-y-auto" : "line-clamp-3"}`}
                >
                  {ad.headline ? `${ad.headline} — ` : ""}
                  {ad.body || ad.description || "No copy"}
                </p>
                <span className="mt-0.5 block text-xs font-semibold text-accent-soft">
                  {expanded ? "Less" : "More"}
                </span>
              </button>
              <TagChips
                tags={shown?.tags ?? ad.tags}
                onPick={(field, value) => onFilters(applyTagFilter(field, value))}
              />
              <TranscriptNote
                adId={(shown ?? ad).ad_id}
                hasTranscript={(shown ?? ad).has_transcript}
                transcriptEmpty={(shown ?? ad).transcript_empty}
              />
              <AdropButton brandSlug={ad.brand_slug} adId={ad.ad_id} />
            </div>
          </>
        )}
      </div>

      <div className="shrink-0 px-3 pb-3 pt-2">
        {undoUp ? (
          <div className="mb-2 flex items-center gap-3 rounded-2xl border border-white/10 bg-ink-700 px-3 py-2">
            <p className="min-w-0 flex-1 text-sm font-medium text-white">Saved to swipe file</p>
            <button
              type="button"
              onClick={() => undoUpvote(undoUp.ad)}
              className="pressable tap inline-flex !min-h-11 items-center justify-center rounded-full bg-white px-4 text-sm font-semibold text-ink-900"
            >
              Undo
            </button>
          </div>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!ad || !likes.ready}
            onClick={upvoteCurrent}
            aria-keyshortcuts="u"
            className="pressable tap inline-flex h-11 !min-h-11 items-center justify-center gap-1.5 rounded-2xl bg-emerald-500 text-sm font-semibold text-white shadow-lg shadow-emerald-500/25 disabled:opacity-40"
          >
            <ThumbIcon up />
            Upvote
          </button>
          <button
            type="button"
            disabled={!ad}
            onClick={downvoteCurrent}
            aria-keyshortcuts="d Delete"
            className="pressable tap inline-flex h-11 !min-h-11 items-center justify-center gap-1.5 rounded-2xl bg-rose-500 text-sm font-semibold text-white shadow-lg shadow-rose-500/25 disabled:opacity-40"
          >
            <ThumbIcon />
            Downvote
          </button>
        </div>
        <p className="mt-1 hidden text-center text-[11px] text-ink-300 md:block">
          Arrows move · U upvote · D downvote · Z undo · Space play · M mute
        </p>
      </div>
      <PreloadUpcoming ads={upcoming} />
      {picker ? (
        <BrandSheet
          brands={brands}
          active={brand}
          order={order}
          onOrder={(next) => {
            setOrder(next);
            haptic(8);
          }}
          onClose={() => setPicker(false)}
          onPick={(slug) => {
            setPicker(false);
            onBrand(slug);
          }}
        />
      ) : null}
    </div>
  );
}

function BrandSheet({
  brands,
  active,
  order,
  onOrder,
  onClose,
  onPick,
}: {
  brands: BrandRow[] | null;
  active: string | null;
  order: VoteOrder;
  onOrder: (order: VoteOrder) => void;
  onClose: () => void;
  onPick: (slug: string | null) => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center">
      <button type="button" className="absolute inset-0 bg-black/60" aria-label="Close" onClick={onClose} />
      <div
        role="dialog"
        aria-label="Choose a brand"
        className="relative max-h-[70dvh] w-full overflow-y-auto rounded-t-3xl bg-ink-800 px-3 pt-3 md:max-w-md md:rounded-3xl"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
      >
        <p className="px-2 py-2 text-sm font-semibold text-white">Order</p>
        {(
          [
            ["default", "Newest brands"],
            ["longest", "Longest running"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={order === value}
            onClick={() => onOrder(value)}
            className={`pressable tap flex w-full items-center rounded-2xl px-3 text-left text-sm ${order === value ? "bg-white/10 font-semibold text-white" : "font-medium text-ink-100"}`}
          >
            {label}
          </button>
        ))}
        <p className="mt-2 px-2 py-2 text-sm font-semibold text-white">Brand</p>
        <button
          type="button"
          onClick={() => onPick(null)}
          className={`pressable tap flex w-full items-center rounded-2xl px-3 text-left text-sm font-medium ${active ? "text-ink-100" : "bg-white/10 text-white"}`}
        >
          All brands
        </button>
        {brands == null ? (
          <p className="px-3 py-4 text-sm text-ink-200">Loading brands…</p>
        ) : (
          brands.map((item) => (
            <button
              key={item.slug}
              type="button"
              onClick={() => onPick(item.slug)}
              className={`pressable tap flex w-full items-center justify-between gap-3 rounded-2xl px-3 text-left text-sm ${active === item.slug ? "bg-white/10 font-semibold text-white" : "font-medium text-ink-50"}`}
            >
              <span className="truncate">{item.name}</span>
              <span className="shrink-0 tabular-nums text-ink-300">{item.count}</span>
            </button>
          ))
        )}
        <button
          type="button"
          onClick={onClose}
          className="pressable tap mt-1 flex w-full items-center justify-center rounded-2xl text-sm font-medium text-ink-200"
        >
          Close
        </button>
      </div>
    </div>
  );
}

function ThumbIcon({ up = false }: { up?: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden className={up ? "" : "rotate-180"}>
      <path
        fill="currentColor"
        d="M2 21h4V9H2v12zm20-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L13.17 1 6.59 7.59C6.22 7.95 6 8.45 6 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z"
      />
    </svg>
  );
}
