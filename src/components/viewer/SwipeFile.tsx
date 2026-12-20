"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emptyIgFilters, type IgFilters } from "@/lib/igFeed";
import type { AdCard } from "@/lib/catalogQuery";
import type { Ad } from "@/lib/types";
import { compareLongestRunning } from "@/lib/adFilters";
import { posterSrc, formatDate } from "@/lib/media";
import { removedKey } from "@/lib/removals";
import { deletionCountdown } from "@/lib/downvotes";
import { viewerJson } from "@/lib/viewerFetch";
import { downloadCreativesZip } from "@/lib/downloadCreative";
import { useLikeSync } from "@/hooks/useLikeSync";
import {
  DEVICE_DOWNVOTES_EVENT,
  readDeviceDownvotes,
  type DeviceDownvote,
} from "@/lib/deviceDownvotes";
import { REMOVAL_EVENT } from "@/lib/removalClient";
import { queueRestore, schedulePermanentRemoval } from "@/lib/removalQueue";
import { haptic } from "@/lib/haptics";
import {
  emptyInsightQuery,
  filtersToQuery,
  hasAnyInsightFilter,
  type InsightFacets,
  type InsightQuery,
} from "@/lib/insightFilters";
import { useAdropQueue } from "@/hooks/useAdropQueue";
import type { AdropItem } from "@/lib/adropQueue";
import { AdOverlay } from "./AdOverlay";
import { FilterBar } from "./FilterBar";
import { InstagramSection } from "./InstagramSection";
import { TagChips, applyTagFilter } from "./InsightBits";
import { RunningBadge, SizeBadge } from "./VariantControls";

const FILE_SORT_KEY = "ad-archive-swipe-sort";
type FileSort = "liked" | "longest";

function readFileSort(): FileSort {
  if (typeof window === "undefined") return "liked";
  try {
    return localStorage.getItem(FILE_SORT_KEY) === "longest" ? "longest" : "liked";
  } catch {
    return "liked";
  }
}

type DownCard = AdCard & { downvoted_at: string };

type FileSection = "liked" | "downvoted" | "adrop" | "ig";

type Props = {
  section: FileSection;
  onSection: (section: FileSection) => void;
  filters?: InsightQuery;
  onFilters?: (patch: Record<string, string | null>) => void;
  onClearFilters?: () => void;
  igFilters?: IgFilters;
  onIgFilters?: (patch: Record<string, string | null>) => void;
  onClearIgFilters?: () => void;
};

export function SwipeFile({
  section,
  onSection,
  filters,
  onFilters = () => {},
  onClearFilters = () => {},
  igFilters,
  onIgFilters = () => {},
  onClearIgFilters = () => {},
}: Props) {
  const likes = useLikeSync();
  const adrop = useAdropQueue();
  const activeFilters = filters ?? emptyInsightQuery();
  const filterQuery = filtersToQuery(activeFilters);
  const [facets, setFacets] = useState<InsightFacets | null>(null);
  const [cardsSettled, setCardsSettled] = useState(false);
  const [cards, setCards] = useState<AdCard[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [fileSort, setFileSort] = useState<FileSort>("liked");
  const [sortSheet, setSortSheet] = useState(false);
  const [igMeta, setIgMeta] = useState({ total: 0, processing: 0 });
  const onIgMeta = useCallback((meta: { total: number; processing: number }) => {
    setIgMeta((prev) => (prev.total === meta.total && prev.processing === meta.processing ? prev : meta));
  }, []);
  const activeIgFilters = igFilters ?? emptyIgFilters();
  const tabListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFileSort(readFileSort());
  }, []);

  useEffect(() => {
    const selected = tabListRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [section, igMeta.total, igMeta.processing]);

  const signature = likes.likes
    .map((item) => `${item.brand_slug}:${item.ad_id}`)
    .join("|");

  useEffect(() => {
    if (!likes.ready || section !== "liked") return;
    let cancel = false;
    setError(null);
    setCardsSettled(false);
    if (likes.likes.length === 0) {
      setCards([]);
      setFacets(null);
      setCardsSettled(true);
      return;
    }
    const keys = likes.likes.map((item) => ({
      brand_slug: item.brand_slug,
      ad_id: item.ad_id,
    }));
    void (async () => {
      try {
        const collected: AdCard[] = [];
        let facetSum: InsightFacets | null = null;
        for (let i = 0; i < keys.length; i += 80) {
          const data = await viewerJson<{ ads: AdCard[]; facets?: InsightFacets }>(
            `/api/ads/batch${filterQuery ? `?${filterQuery}` : ""}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ keys: keys.slice(i, i + 80), view: "card" }),
            }
          );
          collected.push(...data.ads);
          if (data.facets) facetSum = facetSum ? mergeFacets(facetSum, data.facets) : data.facets;
        }
        if (cancel) return;
        const order = new Map(keys.map((item, index) => [removedKey(item.brand_slug, item.ad_id), index]));
        collected.sort(
          (a, b) =>
            (order.get(removedKey(a.brand_slug, a.ad_id)) ?? 0) -
            (order.get(removedKey(b.brand_slug, b.ad_id)) ?? 0)
        );
        setFacets(facetSum);
        setCards(collected);
        setCardsSettled(true);
      } catch {
        if (!cancel) {
          setError("Couldn't load the swipe file.");
          setCardsSettled(true);
        }
      }
    })();
    return () => {
      cancel = true;
    };
  }, [filterQuery, likes.ready, section, signature, likes.likes]);

  const toggle = useCallback((key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  async function downloadSelected(list: AdCard[]) {
    if (list.length === 0) return;
    setBusy(true);
    setNote(null);
    try {
      const ads: Ad[] = [];
      for (let i = 0; i < list.length; i += 40) {
        const slice = list.slice(i, i + 40);
        const data = await viewerJson<{ ads: Ad[] }>("/api/ads/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            keys: slice.map((item) => ({
              brand_slug: item.brand_slug,
              ad_id: item.ad_id,
            })),
            view: "full",
          }),
        });
        ads.push(...data.ads);
      }
      await downloadCreativesZip(ads, ads.length === 1 ? undefined : "swipe-file.zip");
    } catch {
      setNote("Download failed");
    } finally {
      setBusy(false);
    }
  }

  const shown = useMemo(() => {
    if (fileSort !== "longest") return cards;
    return cards.slice().sort((a, b) => compareLongestRunning(a, b));
  }, [cards, fileSort]);

  const open = openIndex != null ? shown[openIndex] : null;

  function chooseFileSort(next: FileSort) {
    setFileSort(next);
    setOpenIndex(null);
    try {
      localStorage.setItem(FILE_SORT_KEY, next);
    } catch {
      /* private mode */
    }
    haptic(8);
  }

  const filtering = hasAnyInsightFilter(activeFilters);

  return (
    <div className="mx-auto w-full max-w-5xl px-3 pt-3">
      {section === "ig" ? null : (
        <FilterBar
          filters={activeFilters}
          count={
            section === "liked"
              ? likes.ready && cardsSettled
                ? shown.length
                : null
              : section === "adrop"
                ? adrop.ready
                  ? adrop.items.length
                  : null
                : null
          }
          facets={section === "liked" && cardsSettled ? facets : null}
          onChange={onFilters}
          onClear={onClearFilters}
        />
      )}
      <div className="mb-3 flex items-center gap-2">
        <div ref={tabListRef} className="flex min-w-0 flex-1 gap-1 overflow-x-auto rounded-full bg-ink-800 p-1" role="tablist" aria-label="Swipe file">
          {(
            [
              ["liked", "Liked"],
              ["downvoted", "Downvoted"],
              ["adrop", "AD DROP"],
              ["ig", "Instagram"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={section === value}
              onClick={() => {
                setSelecting(false);
                setSelected(new Set());
                setOpenIndex(null);
                setSortSheet(false);
                onSection(value);
              }}
              className={`pressable tap inline-flex shrink-0 items-center justify-center rounded-full px-3 text-sm font-semibold sm:flex-1 ${section === value ? "bg-white text-ink-900" : "text-ink-100"}`}
            >
              {label}
              {value === "adrop" && adrop.items.length > 0 ? (
                <span className={`ml-1 rounded-full px-1.5 text-[10px] tabular-nums ${section === value ? "bg-ink-900 text-white" : "bg-accent text-white"}`}>
                  {adrop.items.length}
                </span>
              ) : null}
              {value === "ig" && igMeta.total > 0 ? (
                <span className={`ml-1 inline-flex items-center gap-1 rounded-full px-1.5 text-[10px] tabular-nums ${section === value ? "bg-ink-900 text-white" : "bg-accent text-white"}`}>
                  {igMeta.total}
                  {igMeta.processing > 0 ? (
                    <span className={`inline-block h-1.5 w-1.5 rounded-full ${section === value ? "bg-accent" : "bg-white"}`} aria-label="Processing" />
                  ) : null}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </div>

      {section === "downvoted" ? (
        <DownvotedPanel filterQuery={filterQuery} filtering={filtering} onClear={onClearFilters} />
      ) : section === "ig" ? null : section === "adrop" ? (
        <>
          {adrop.error ? <p className="mb-3 text-sm text-rose-300">{adrop.error}</p> : null}
          <AdropPanel
            items={adrop.items}
            ready={adrop.ready}
            filterQuery={filterQuery}
            filtering={filtering}
            onClear={onClearFilters}
            onUnqueue={(adId) => {
              void adrop.unqueue(adId).catch(() => {});
            }}
          />
        </>
      ) : (
        <>
          <div className="mb-3 flex items-center justify-between gap-2">
            <p className="min-w-0 flex-1 truncate text-sm text-ink-200">
              {likes.ready && cardsSettled ? `${shown.length} liked` : "Loading likes…"}
              {likes.syncing ? " · syncing" : ""}
              {fileSort === "longest" ? " · Longest" : ""}
            </p>
            <button
              type="button"
              onClick={() => setSortSheet(true)}
              className="pressable tap inline-flex shrink-0 items-center justify-center rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-white"
            >
              Sort
            </button>
            <button
              type="button"
              onClick={() => {
                setSelecting((on) => !on);
                setSelected(new Set());
              }}
              className="pressable tap inline-flex shrink-0 items-center justify-center rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-white"
            >
              {selecting ? "Done" : "Select"}
            </button>
          </div>
          {likes.error ? <p className="mb-3 text-sm text-amber-200">{likes.error}</p> : null}
          {error ? <p className="mb-3 text-sm text-rose-300">{error}</p> : null}
          {note ? <p className="mb-3 text-sm text-rose-300">{note}</p> : null}
          {likes.ready && cardsSettled && cards.length === 0 ? (
            filtering && likes.likes.length > 0 ? (
              <EmptyFilters onClear={onClearFilters} />
            ) : (
              <div className="rounded-2xl border border-dashed border-white/15 px-5 py-12 text-center">
                <p className="text-lg font-semibold text-white">No liked ads yet</p>
                <p className="mt-2 text-sm text-ink-200">Upvotes from the Vote tab land here, on every device.</p>
              </div>
            )
          ) : (
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              {shown.map((card, index) => {
                const key = removedKey(card.brand_slug, card.ad_id);
                const poster = card.poster ? posterSrc(card.poster) : null;
                const on = selected.has(key);
                return (
                  <li key={key}>
                    <button
                      type="button"
                      onClick={() => {
                        if (selecting) toggle(key);
                        else setOpenIndex(index);
                      }}
                      className="pressable block w-full text-left"
                    >
                      <span className={`relative block aspect-[4/5] overflow-hidden rounded-2xl bg-ink-700 ring-2 ${on ? "ring-accent" : "ring-transparent"}`}>
                        {poster ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={poster} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                        ) : null}
                        <SizeBadge extra={card.extra_sizes} />
                        <RunningBadge days={card.running_days} active={fileSort === "longest"} />
                        {selecting ? (
                          <span className={`absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${on ? "bg-accent text-white" : "bg-black/60 text-white"}`}>
                            {on ? "✓" : ""}
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-1 block truncate text-xs font-medium text-ink-100">{card.page_name}</span>
                    </button>
                    <div className="mt-1">
                      <TagChips tags={card.tags} onPick={(field, value) => onFilters(applyTagFilter(field, value))} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {selecting && selected.size > 0 ? (
            <div
              className="sticky bottom-2 mt-3 flex gap-2 rounded-2xl border border-white/10 bg-ink-800/95 p-2"
            >
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void downloadSelected(shown.filter((card) => selected.has(removedKey(card.brand_slug, card.ad_id))))
                }
                className="pressable tap inline-flex flex-1 items-center justify-center rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50"
              >
                {busy ? "Preparing…" : `Download ${selected.size}`}
              </button>
              <button
                type="button"
                onClick={() => {
                  for (const card of shown) {
                    const key = removedKey(card.brand_slug, card.ad_id);
                    if (selected.has(key)) {
                      likes.unlike(card.brand_slug, card.ad_id);
                      for (const id of card.variant_ids) likes.unlike(card.brand_slug, id);
                    }
                  }
                  setSelected(new Set());
                  setSelecting(false);
                }}
                className="pressable tap inline-flex flex-1 items-center justify-center rounded-xl border border-white/10 bg-ink-700 text-sm font-semibold text-white"
              >
                Unlike
              </button>
            </div>
          ) : null}
        </>
      )}

      <div className={section === "ig" ? undefined : "hidden"}>
        <InstagramSection
          active={section === "ig"}
          filters={activeIgFilters}
          onFilters={onIgFilters}
          onClear={onClearIgFilters}
          onMeta={onIgMeta}
        />
      </div>

      {open ? (
        <AdOverlay
          brand={open.brand_slug}
          adId={open.ad_id}
          onClose={() => setOpenIndex(null)}
          onPrev={
            openIndex != null && openIndex > 0
              ? () => setOpenIndex(openIndex - 1)
              : undefined
          }
          onNext={
            openIndex != null && openIndex < shown.length - 1
              ? () => setOpenIndex(openIndex + 1)
              : undefined
          }
          onFilter={(field, value) => onFilters(applyTagFilter(field, value))}
          footer={() => (
            <button
              type="button"
              onClick={() => {
                likes.unlike(open.brand_slug, open.ad_id);
                for (const id of open.variant_ids) likes.unlike(open.brand_slug, id);
                setOpenIndex(null);
              }}
              className="pressable tap inline-flex w-full items-center justify-center rounded-2xl border border-white/10 bg-ink-700 text-sm font-semibold text-white"
            >
              Unlike
            </button>
          )}
        />
      ) : null}

      {sortSheet ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center">
          <button type="button" className="absolute inset-0 bg-black/60" aria-label="Close sort" onClick={() => setSortSheet(false)} />
          <div
            role="dialog"
            aria-label="Sort"
            className="relative w-full rounded-t-3xl bg-ink-800 p-4 md:max-w-md md:rounded-3xl"
            style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
          >
            <p className="mb-2 text-sm font-semibold text-white">Order</p>
            <div className="grid gap-2">
              {(
                [
                  ["liked", "Recently liked"],
                  ["longest", "Longest running"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => chooseFileSort(value)}
                  className={`pressable tap rounded-2xl px-3 text-left text-sm font-semibold ${fileSort === value ? "bg-white text-ink-900" : "bg-ink-700 text-white"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setSortSheet(false)}
              className="pressable tap mt-4 w-full rounded-2xl bg-accent text-sm font-semibold text-white"
            >
              Done
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function mergeFacets(left: InsightFacets, right: InsightFacets): InsightFacets {
  const hook = { ...left.hook };
  const angle = { ...left.angle };
  const offer = { ...left.offer };
  const brand = { ...left.brand };
  for (const [key, value] of Object.entries(right.hook)) hook[key] = (hook[key] ?? 0) + value;
  for (const [key, value] of Object.entries(right.angle)) angle[key] = (angle[key] ?? 0) + value;
  for (const [key, value] of Object.entries(right.offer)) offer[key] = (offer[key] ?? 0) + value;
  for (const [key, value] of Object.entries(right.brand)) brand[key] = (brand[key] ?? 0) + value;
  return {
    hook,
    angle,
    offer,
    brand,
    format: {
      image: left.format.image + right.format.image,
      video: left.format.video + right.format.video,
      ugc: left.format.ugc + right.format.ugc,
      produced: left.format.produced + right.format.produced,
    },
  };
}

function EmptyFilters({ onClear }: { onClear: () => void }) {
  return (
    <div className="rounded-2xl border border-dashed border-white/15 px-5 py-12 text-center">
      <p className="text-lg font-semibold text-white">No ads match</p>
      <p className="mt-2 text-sm text-ink-200">Try a wider search or clear the filters.</p>
      <button
        type="button"
        onClick={onClear}
        className="pressable tap mt-4 inline-flex items-center justify-center rounded-2xl bg-accent px-4 text-sm font-semibold text-white"
      >
        Clear filters
      </button>
    </div>
  );
}

function melbourneStamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(parsed));
}

function AdropPanel({
  items,
  ready,
  filterQuery,
  filtering,
  onClear,
  onUnqueue,
}: {
  items: AdropItem[];
  ready: boolean;
  filterQuery: string;
  filtering: boolean;
  onClear: () => void;
  onUnqueue: (adId: string) => void;
}) {
  const [cards, setCards] = useState<AdCard[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = items.map((item) => item.ad_id).join("|");

  useEffect(() => {
    if (items.length === 0) {
      setCards([]);
      setLoaded(true);
      return;
    }
    setLoaded(false);
    let cancel = false;
    void (async () => {
      try {
        const collected: AdCard[] = [];
        const keys = items.map((item) => ({ brand_slug: item.brand, ad_id: item.ad_id }));
        for (let i = 0; i < keys.length; i += 80) {
          const data = await viewerJson<{ ads: AdCard[] }>(
            `/api/ads/batch${filterQuery ? `?${filterQuery}` : ""}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ keys: keys.slice(i, i + 80), view: "card" }),
            }
          );
          collected.push(...data.ads);
        }
        if (!cancel) {
          setCards(collected);
          setLoaded(true);
        }
      } catch {
        if (!cancel) {
          setError("Couldn't load the AD DROP queue.");
          setLoaded(true);
        }
      }
    })();
    return () => {
      cancel = true;
    };
    // key captures the queued ids; filterQuery refetches when filters change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterQuery, key]);

  const byId = new Map(cards.map((card) => [card.ad_id, card]));
  const visible = filtering ? items.filter((item) => byId.has(item.ad_id)) : items;

  if (!ready || (items.length > 0 && !loaded)) {
    return <p className="text-sm text-ink-300">Loading…</p>;
  }
  if (items.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-white/15 px-5 py-12 text-center">
        <p className="text-lg font-semibold text-white">Nothing queued for AD DROP</p>
        <p className="mt-2 text-sm text-ink-200">Send an ad from a card and it will wait here for the bot.</p>
      </div>
    );
  }
  if (error && visible.length === 0) return <p className="text-sm text-rose-300">{error}</p>;
  if (visible.length === 0) return <EmptyFilters onClear={onClear} />;

  return (
    <ul className="space-y-3">
      {visible.map((item) => {
        const card = byId.get(item.ad_id);
        const poster = card?.poster ? posterSrc(card.poster) : null;
        return (
          <li key={item.ad_id} className="flex gap-3 rounded-2xl border border-white/10 bg-ink-800/80 p-3">
            <div className="h-20 w-16 shrink-0 overflow-hidden rounded-xl bg-ink-700">
              {poster ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={poster} alt="" className="h-full w-full object-cover" />
              ) : null}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className="truncate text-sm font-semibold text-white">{card?.page_name ?? item.brand_name}</p>
                <p className="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-ink-300">{item.status}</p>
              </div>
              {card?.headline ? <p className="mt-0.5 line-clamp-2 text-sm text-ink-100">{card.headline}</p> : null}
              {item.note ? <p className="mt-1 text-sm text-ink-50">{item.note}</p> : null}
              <p className="mt-1 text-xs text-ink-300">
                Queued {melbourneStamp(item.queued_at)}
                {item.status === "sent" && item.sent_at ? ` · Sent ${melbourneStamp(item.sent_at)}` : ""}
              </p>
              {item.status === "queued" ? (
                <button
                  type="button"
                  onClick={() => onUnqueue(item.ad_id)}
                  className="pressable tap mt-2 inline-flex items-center justify-center rounded-xl border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-white"
                >
                  Un-queue
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function DownvotedPanel({
  filterQuery,
  filtering,
  onClear,
}: {
  filterQuery: string;
  filtering: boolean;
  onClear: () => void;
}) {
  const [server, setServer] = useState<DownCard[]>([]);
  const [device, setDevice] = useState<DeviceDownvote[]>([]);
  const [extra, setExtra] = useState<AdCard[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [confirming, setConfirming] = useState<string | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    void viewerJson<{ ads: DownCard[] }>(`/api/ads/downvoted${filterQuery ? `?${filterQuery}` : ""}`)
      .then((data) => setServer(data.ads))
      .catch(() => setError("Couldn't load downvoted ads."));
  }, [filterQuery]);

  useEffect(() => {
    reload();
    const read = () => setDevice(readDeviceDownvotes());
    read();
    const tick = window.setInterval(() => setNow(Date.now()), 30_000);
    const onChange = () => {
      read();
      reload();
    };
    window.addEventListener(DEVICE_DOWNVOTES_EVENT, onChange);
    window.addEventListener("ad-archive-restored", onChange);
    window.addEventListener(REMOVAL_EVENT, onChange);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener(DEVICE_DOWNVOTES_EVENT, onChange);
      window.removeEventListener("ad-archive-restored", onChange);
      window.removeEventListener(REMOVAL_EVENT, onChange);
    };
  }, [reload]);

  const missing = useMemo(() => {
    const have = new Set(server.map((ad) => removedKey(ad.brand_slug, ad.ad_id)));
    return device.filter((item) => !have.has(removedKey(item.brandSlug, item.adId)));
  }, [device, server]);

  const missingKey = missing.map((item) => `${item.brandSlug}:${item.adId}`).join("|");

  useEffect(() => {
    if (missing.length === 0) {
      setExtra([]);
      return;
    }
    let cancel = false;
    void viewerJson<{ ads: AdCard[] }>("/api/ads/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        keys: missing.map((item) => ({ brand_slug: item.brandSlug, ad_id: item.adId })),
        view: "card",
      }),
    })
      .then((data) => {
        if (!cancel) setExtra(data.ads);
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
    // missingKey captures the device-only rows
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingKey]);

  const rows = useMemo(() => {
    const map = new Map<string, DownCard>();
    for (const ad of server) map.set(removedKey(ad.brand_slug, ad.ad_id), ad);
    const extras = new Map(extra.map((ad) => [removedKey(ad.brand_slug, ad.ad_id), ad]));
    for (const item of device) {
      const key = removedKey(item.brandSlug, item.adId);
      if (map.has(key)) continue;
      const card = extras.get(key);
      if (!card) continue;
      map.set(key, { ...card, downvoted_at: item.downvotedAt });
    }
    return [...map.values()]
      .filter((ad) => !excluded.has(removedKey(ad.brand_slug, ad.ad_id)))
      .sort((a, b) => a.downvoted_at.localeCompare(b.downvoted_at));
  }, [device, excluded, extra, server]);

  if (error && rows.length === 0) {
    return <p className="text-sm text-rose-300">{error}</p>;
  }
  if (rows.length === 0) {
    if (filtering) return <EmptyFilters onClear={onClear} />;
    return (
      <div className="rounded-2xl border border-dashed border-white/15 px-5 py-12 text-center">
        <p className="text-sm text-ink-100">Nothing is waiting to be deleted. Downvoted ads stay here for 24 hours.</p>
      </div>
    );
  }

  return (
    <ul className="space-y-3">
      {rows.map((ad) => {
        const key = removedKey(ad.brand_slug, ad.ad_id);
        const poster = ad.poster ? posterSrc(ad.poster) : null;
        const confirmingThis = confirming === key;
        return (
          <li key={key} className="flex gap-3 rounded-2xl border border-white/10 bg-ink-800/80 p-3">
            <div className="h-20 w-16 shrink-0 overflow-hidden rounded-xl bg-ink-700">
              {poster ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={poster} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
              ) : null}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className="truncate text-sm font-semibold text-white">{ad.page_name}</p>
                <p className="shrink-0 text-xs font-medium text-rose-200">{deletionCountdown(ad.downvoted_at, now)}</p>
              </div>
              <p className="mt-0.5 text-xs text-ink-300">
                {formatDate(ad.start_date)}
                {ad.extra_sizes > 0 ? ` · +${ad.extra_sizes} sizes` : ""}
              </p>
              {ad.headline ? <p className="mt-1 line-clamp-2 text-sm text-ink-100">{ad.headline}</p> : null}
              {confirmingThis ? (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    className="pressable tap inline-flex flex-1 items-center justify-center rounded-xl bg-rose-500 px-3 text-sm font-semibold text-white"
                    onClick={() => {
                      haptic(20);
                      setExcluded((prev) => new Set(prev).add(key));
                      setConfirming(null);
                      schedulePermanentRemoval(ad.brand_slug, ad.ad_id);
                    }}
                  >
                    Delete now
                  </button>
                  <button
                    type="button"
                    className="pressable tap inline-flex items-center justify-center rounded-xl border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-white"
                    onClick={() => setConfirming(null)}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    className="pressable tap inline-flex flex-1 items-center justify-center rounded-xl bg-emerald-500 px-3 text-sm font-semibold text-white"
                    onClick={() => {
                      haptic(10);
                      setExcluded((prev) => new Set(prev).add(key));
                      queueRestore(ad.brand_slug, ad.ad_id);
                    }}
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    className="pressable tap inline-flex items-center justify-center rounded-xl border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-white"
                    onClick={() => setConfirming(key)}
                  >
                    Delete now
                  </button>
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
