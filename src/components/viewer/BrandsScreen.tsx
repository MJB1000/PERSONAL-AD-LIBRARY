"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AdCard } from "@/lib/catalogQuery";
import type { AdSort, AdTimeWindow } from "@/lib/types";
import { isAdSort, isAdTimeWindow, SORT_OPTIONS, WINDOW_OPTIONS } from "@/lib/adFilters";
import { posterSrc } from "@/lib/media";
import { removedKey } from "@/lib/removals";
import { viewerJson } from "@/lib/viewerFetch";
import { haptic } from "@/lib/haptics";
import { useLikeSync } from "@/hooks/useLikeSync";
import { scheduleRemoval } from "@/lib/removalQueue";
import { AdOverlay } from "./AdOverlay";
import { applyTagFilter } from "./InsightBits";
import { RunningBadge, SizeBadge, groupIsLiked } from "./VariantControls";

const SORT_KEY = "ad-archive-brand-sort";
const WINDOW_KEY = "ad-archive-brand-window";

type BrandRow = {
  slug: string;
  name: string;
  count: number;
  poster: string | null;
  ads_library_url: string | null;
};

type BrowseResponse = {
  ads: AdCard[];
  total: number;
  nextCursor: string | null;
};

type Props = {
  brand: string | null;
  adId: string | null;
  onBrand: (slug: string | null) => void;
  onAd: (adId: string | null) => void;
  onFilters?: (patch: Record<string, string | null>) => void;
};

function readSort(): AdSort {
  if (typeof window === "undefined") return "recent";
  const value = localStorage.getItem(SORT_KEY);
  return isAdSort(value) ? value : "recent";
}

function readWindow(): AdTimeWindow {
  if (typeof window === "undefined") return "all";
  const value = localStorage.getItem(WINDOW_KEY);
  return isAdTimeWindow(value) ? value : "all";
}

export function BrandsScreen({ brand, adId, onBrand, onAd, onFilters }: Props) {
  const [brands, setBrands] = useState<BrandRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancel = false;
    void viewerJson<{ brands: BrandRow[] }>("/api/ads/brands")
      .then((data) => {
        if (!cancel) setBrands(data.brands);
      })
      .catch(() => {
        if (!cancel) setError("Couldn't load brands.");
      });
    return () => {
      cancel = true;
    };
  }, []);

  if (brand) {
    const row = brands?.find((item) => item.slug === brand) ?? null;
    return (
      <BrandAds
        slug={brand}
        name={row?.name ?? brand}
        libraryUrl={row?.ads_library_url ?? null}
        known={brands == null ? null : Boolean(row)}
        adId={adId}
        onBack={() => onBrand(null)}
        onAd={onAd}
        onFilters={onFilters}
      />
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-3 pt-3">
      <h1 className="mb-3 text-xl font-semibold text-white">Brands</h1>
      {error ? <p className="text-sm text-rose-300">{error}</p> : null}
      {brands == null && !error ? (
        <div className="space-y-2" aria-hidden>
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="skeleton h-16 rounded-2xl" />
          ))}
        </div>
      ) : null}
      <ul className="space-y-2">
        {(brands ?? []).map((item) => {
          const poster = item.poster ? posterSrc(item.poster) : null;
          return (
            <li key={item.slug}>
              <button
                type="button"
                onClick={() => onBrand(item.slug)}
                className="pressable tap flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-ink-800/70 px-2 py-2 text-left"
              >
                <span className="h-14 w-11 shrink-0 overflow-hidden rounded-xl bg-ink-700">
                  {poster ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={poster} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                  ) : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-semibold text-white">{item.name}</span>
                  <span className="block text-xs text-ink-300">
                    {item.count === 0 ? "Awaiting capture" : item.count === 1 ? "1 ad" : `${item.count} ads`}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function BrandAds({
  slug,
  name,
  libraryUrl,
  known,
  adId,
  onBack,
  onAd,
  onFilters,
}: {
  slug: string;
  name: string;
  libraryUrl: string | null;
  known: boolean | null;
  adId: string | null;
  onBack: () => void;
  onAd: (adId: string | null) => void;
  onFilters?: (patch: Record<string, string | null>) => void;
}) {
  const likes = useLikeSync();
  const [sort, setSort] = useState<AdSort>("recent");
  const [timeWindow, setTimeWindow] = useState<AdTimeWindow>("all");
  const [ready, setReady] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [ads, setAds] = useState<AdCard[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const requestRef = useRef(0);

  useEffect(() => {
    setSort(readSort());
    setTimeWindow(readWindow());
    setReady(true);
  }, []);

  const load = useCallback(
    async (nextCursor: string | null, replace: boolean) => {
      if (!replace && loadingRef.current) return;
      const generation = ++requestRef.current;
      loadingRef.current = true;
      setLoading(true);
      if (replace) setError(null);
      try {
        const params = new URLSearchParams();
        params.set("brand", slug);
        params.set("sort", sort);
        params.set("window", timeWindow);
        params.set("limit", "24");
        if (nextCursor) params.set("cursor", nextCursor);
        const data = await viewerJson<BrowseResponse>(`/api/ads/browse?${params.toString()}`);
        if (generation !== requestRef.current) return;
        setAds((prev) => {
          const merged = replace ? data.ads : [...prev, ...data.ads];
          const seen = new Set<string>();
          return merged.filter((ad) => {
            const key = removedKey(ad.brand_slug, ad.ad_id);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        });
        setTotal(data.total);
        setCursor(data.nextCursor);
      } catch {
        if (replace) setError("Couldn't load ads for this brand.");
      } finally {
        if (generation === requestRef.current) {
          loadingRef.current = false;
          setLoading(false);
        }
      }
    },
    [slug, sort, timeWindow]
  );

  useEffect(() => {
    if (!ready) return;
    setAds([]);
    setCursor(null);
    setTotal(null);
    void load(null, true);
  }, [load, ready]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !cursor) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void load(cursor, false);
      },
      { rootMargin: "480px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [cursor, load]);

  function chooseSort(next: AdSort) {
    setSort(next);
    localStorage.setItem(SORT_KEY, next);
    haptic(8);
  }

  function chooseWindow(next: AdTimeWindow) {
    setTimeWindow(next);
    localStorage.setItem(WINDOW_KEY, next);
    haptic(8);
  }

  const sortLabel = SORT_OPTIONS.find((item) => item.value === sort)?.label ?? "Recent";
  const windowLabel = WINDOW_OPTIONS.find((item) => item.value === timeWindow)?.label ?? "All time";
  const openIndex = adId ? ads.findIndex((ad) => ad.ad_id === adId) : -1;
  const open = openIndex >= 0 ? ads[openIndex] : null;

  if (known === false) {
    return (
      <div className="px-4 pt-6">
        <button type="button" onClick={onBack} className="pressable tap text-sm font-semibold text-ink-100">
          ← Brands
        </button>
        <p className="mt-6 text-lg font-semibold text-white">Brand not found</p>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-3 pt-3">
      <div className="mb-3 flex items-center gap-2">
        <button type="button" onClick={onBack} className="pressable tap shrink-0 rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-white">
          ← Brands
        </button>
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold text-white">{name}</h1>
        <button
          type="button"
          onClick={() => setSheet(true)}
          className="pressable tap shrink-0 rounded-full bg-accent px-3 text-sm font-semibold text-white"
        >
          Sort
        </button>
      </div>
      <p className="mb-3 text-xs text-ink-300">
        {sortLabel} · {windowLabel}
        {total != null ? ` · ${total}` : ""}
      </p>
      {error ? <p className="mb-3 text-sm text-rose-300">{error}</p> : null}
      {!loading && ads.length === 0 && !error ? (
        <div className="rounded-2xl border border-dashed border-white/15 px-5 py-12 text-center">
          <p className="text-base font-semibold text-white">
            {timeWindow === "14d" ? "No ads in the last 14 days" : "Awaiting capture"}
          </p>
          {libraryUrl ? (
            <a
              href={libraryUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="pressable tap mt-4 inline-flex items-center justify-center rounded-full bg-accent px-4 text-sm font-semibold text-white"
            >
              Open Meta Ads Library
            </a>
          ) : null}
        </div>
      ) : (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {ads.map((card) => {
            const poster = card.poster ? posterSrc(card.poster) : null;
            return (
              <li key={card.ad_id}>
                <button type="button" onClick={() => onAd(card.ad_id)} className="pressable block w-full text-left">
                  <span className="relative block aspect-[4/5] overflow-hidden rounded-2xl bg-ink-700">
                    {poster ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={poster} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                    ) : null}
                    <SizeBadge extra={card.extra_sizes} />
                    <RunningBadge days={card.running_days} active={sort === "longest"} />
                  </span>
                  <span className="mt-1 block truncate text-xs font-medium text-ink-100">
                    {card.headline || card.page_name}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div ref={sentinel} className="h-8" />
      {loading ? <p className="pb-4 text-center text-sm text-ink-300">Loading…</p> : null}

      {sheet ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center">
          <button type="button" className="absolute inset-0 bg-black/60" aria-label="Close sort" onClick={() => setSheet(false)} />
          <div
            role="dialog"
            aria-label="Sort"
            className="relative w-full rounded-t-3xl bg-ink-800 p-4 md:max-w-md md:rounded-3xl"
            style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
          >
            <p className="mb-2 text-sm font-semibold text-white">Order</p>
            <div className="mb-4 grid gap-2">
              {SORT_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => chooseSort(option.value)}
                  className={`pressable tap rounded-2xl px-3 text-left text-sm font-semibold ${sort === option.value ? "bg-white text-ink-900" : "bg-ink-700 text-white"}`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <p className="mb-2 text-sm font-semibold text-white">Time</p>
            <div className="grid gap-2">
              {WINDOW_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => chooseWindow(option.value)}
                  className={`pressable tap rounded-2xl px-3 text-left text-sm font-semibold ${timeWindow === option.value ? "bg-white text-ink-900" : "bg-ink-700 text-white"}`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setSheet(false)}
              className="pressable tap mt-4 w-full rounded-2xl bg-accent text-sm font-semibold text-white"
            >
              Done
            </button>
          </div>
        </div>
      ) : null}

      {adId ? (
        <AdOverlay
          brand={slug}
          adId={adId}
          onClose={() => onAd(null)}
          onPrev={openIndex > 0 ? () => onAd(ads[openIndex - 1].ad_id) : undefined}
          onNext={
            open && openIndex < ads.length - 1 ? () => onAd(ads[openIndex + 1].ad_id) : undefined
          }
          onFilter={onFilters ? (field, value) => onFilters(applyTagFilter(field, value)) : undefined}
          footer={(ad) => {
            const liked = groupIsLiked(likes.isLiked, ad);
            return (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (liked) {
                      likes.unlike(ad.brand_slug, ad.ad_id);
                      for (const variant of ad.variants ?? []) {
                        likes.unlike(ad.brand_slug, variant.ad_id);
                      }
                    } else likes.like(ad.brand_slug, ad.ad_id);
                  }}
                  className="pressable tap inline-flex items-center justify-center rounded-2xl bg-emerald-500 text-sm font-semibold text-white"
                >
                  {liked ? "Unlike" : "Upvote"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    scheduleRemoval(ad.brand_slug, ad.ad_id);
                    onAd(null);
                  }}
                  className="pressable tap inline-flex items-center justify-center rounded-2xl bg-rose-500 text-sm font-semibold text-white"
                >
                  Downvote
                </button>
              </div>
            );
          }}
        />
      ) : null}
    </div>
  );
}
