"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { useRouter } from "next/navigation";
import type { Ad } from "@/lib/types";
import { formatDate } from "@/lib/media";
import { localVideoPaths, posterSrc } from "@/lib/media";
import { REMOVAL_EVENT, readCommittedRemovalKeys, type RemovalEventDetail } from "@/lib/removalClient";
import { removalHiddenKeys, scheduleRemoval, undoLatest } from "@/lib/removalQueue";
import { removedKey } from "@/lib/removals";
import { useAdVotes } from "@/hooks/useAdVotes";
import { useMediaRetry } from "@/hooks/useMediaRetry";
import { useMutePreference } from "@/hooks/useMutePreference";
import { MuteButton } from "@/components/MuteButton";
import { haptic } from "@/lib/haptics";
import {
  DEFAULT_BROWSE_FILTERS,
  buildWatchQueue,
  readStoredBrowseFilters,
  watchContextLabel,
  type WatchInitial,
  type WatchQueueMode,
} from "@/lib/watchQueue";
import { FILTERS_EVENT } from "@/lib/adFilters";

type Props = {
  ads: Ad[];
  initial: WatchInitial;
};

export function WatchScreen({ ads, initial }: Props) {
  const router = useRouter();
  const { votes, hydrated, setVote } = useAdVotes();
  const { muted, toggleMute } = useMutePreference();
  const [storedReady, setStoredReady] = useState(false);
  const [stored, setStored] = useState(DEFAULT_BROWSE_FILTERS);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [mode, setMode] = useState<WatchQueueMode>(initial.queue);
  const [index, setIndex] = useState(0);
  const [tally, setTally] = useState({ up: 0, down: 0 });
  const [expanded, setExpanded] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const pausedByUser = useRef(false);

  useEffect(() => {
    const read = () => setStored(readStoredBrowseFilters());
    read();
    setHidden(removalHiddenKeys());
    setStoredReady(true);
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
    window.addEventListener(FILTERS_EVENT, read);
    window.addEventListener(REMOVAL_EVENT, onHidden);
    return () => {
      window.removeEventListener(FILTERS_EVENT, read);
      window.removeEventListener(REMOVAL_EVENT, onHidden);
    };
  }, []);

  const filters = {
    sort: initial.sort ?? stored.sort,
    type: initial.type ?? stored.type,
    window: initial.window ?? stored.window,
    brand: initial.hasBrandParam ? initial.brand : stored.brand,
  };
  const ready = storedReady || Boolean(initial.sort && initial.window);

  const queue = useMemo(
    () =>
      buildWatchQueue(ads, {
        sort: filters.sort,
        type: filters.type,
        window: filters.window,
        brandSlug: filters.brand,
        votes: hydrated ? votes : {},
        hidden,
        mode,
      }),
    [
      ads,
      filters.sort,
      filters.type,
      filters.window,
      filters.brand,
      votes,
      hydrated,
      hidden,
      mode,
    ]
  );

  const ad = queue[index] ?? null;
  const atEnd = ready && queue.length > 0 && index >= queue.length;

  useEffect(() => {
    setExpanded(false);
    pausedByUser.current = false;
  }, [ad?.brand_slug, ad?.ad_id]);

  useEffect(() => {
    const root = document.documentElement;
    const bar = barRef.current;
    if (!bar) return;
    const apply = () => {
      const height = Math.ceil(bar.getBoundingClientRect().height);
      root.style.setProperty("--curation-toast-bottom", `${height + 12}px`);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--curation-toast-bottom");
    };
  }, [ad?.ad_id, atEnd, ready]);

  const exit = useCallback(() => {
    if (window.history.length > 1) router.back();
    else router.push("/");
  }, [router]);

  const go = useCallback(
    (delta: number) => {
      setIndex((current) => {
        const next = current + delta;
        if (next < 0) return 0;
        if (next > queue.length) return queue.length;
        return next;
      });
    },
    [queue.length]
  );

  const upvoteCurrent = useCallback(() => {
    if (!ad || !hydrated) return;
    haptic(12);
    setVote(ad.brand_slug, ad.ad_id, "up");
    setTally((t) => ({ ...t, up: t.up + 1 }));
    if (mode === "unvoted") {
      // The ad drops out of the queue, so the next one slides into this index.
      return;
    }
    setIndex((current) => current + 1);
  }, [ad, hydrated, mode, setVote]);

  const downvoteCurrent = useCallback(() => {
    if (!ad) return;
    haptic(18);
    scheduleRemoval(ad.brand_slug, ad.ad_id);
    setTally((t) => ({ ...t, down: t.down + 1 }));
  }, [ad]);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      pausedByUser.current = false;
      void el.play().catch(() => {});
    } else {
      pausedByUser.current = true;
      el.pause();
    }
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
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
        event.preventDefault();
        exit();
        return;
      }
      if (key === " " || key === "Spacebar") {
        if (target instanceof HTMLElement && (target.tagName === "BUTTON" || target.tagName === "A")) {
          return;
        }
        event.preventDefault();
        togglePlay();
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
        if (undoLatest()) setTally((t) => ({ ...t, down: Math.max(0, t.down - 1) }));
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
  }, [downvoteCurrent, exit, go, toggleMute, togglePlay, upvoteCurrent]);

  const upcoming = queue.slice(index + 1, index + 3);
  const brandName = filters.brand
    ? ads.find((entry) => entry.brand_slug === filters.brand)?.page_name ?? filters.brand
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-ink-900 text-white"
      style={{
        paddingTop: "max(0.25rem, env(safe-area-inset-top))",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <header className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          onClick={exit}
          className="pressable tap inline-flex items-center justify-center rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-ink-50"
        >
          Back
        </button>
        <div className="min-w-0 flex-1 text-center">
          <p className="text-sm font-semibold tabular-nums text-white" aria-live="polite">
            {queue.length === 0 ? "0 / 0" : atEnd ? `${queue.length} / ${queue.length}` : `${index + 1} / ${queue.length}`}
          </p>
          <p className="truncate text-[11px] text-ink-300">
            {watchContextLabel(
              { window: filters.window, brand: filters.brand },
              brandName
            )}
          </p>
        </div>
        <p className="shrink-0 text-right text-xs font-semibold tabular-nums text-ink-100">
          <span className="text-emerald-300">↑ {tally.up}</span>
          <span className="mx-1 text-ink-400">·</span>
          <span className="text-rose-300">↓ {tally.down}</span>
        </p>
      </header>

      <div className="flex gap-1.5 px-3 pb-2" role="group" aria-label="Watch queue">
        {(
          [
            ["unvoted", "Unvoted"],
            ["all", "All"],
            ["upvoted", "Upvoted"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => {
              haptic(8);
              setMode(value);
              setIndex(0);
            }}
            className={`pressable tap inline-flex flex-1 items-center justify-center rounded-full px-2 text-sm font-medium ${
              mode === value
                ? "bg-accent text-white"
                : "border border-white/10 bg-ink-700 text-ink-100"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {!ready ? (
          <WatchSkeleton />
        ) : !ad ? (
          <CaughtUp empty={queue.length === 0} onExit={exit} onRewind={() => setIndex(0)} />
        ) : (
          <>
            <WatchStage
              ad={ad}
              muted={muted}
              onToggleMute={toggleMute}
              videoRef={videoRef}
              pausedByUser={pausedByUser}
              onPrev={() => go(-1)}
              onNext={() => go(1)}
              onTogglePlay={togglePlay}
            />
            <div className="shrink-0 space-y-1 px-4 pt-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="truncate text-base font-semibold text-white">{ad.page_name}</p>
                <p className="shrink-0 text-sm text-ink-200">{formatDate(ad.start_date)}</p>
              </div>
              <button
                type="button"
                onClick={() => setExpanded((open) => !open)}
                className="w-full text-left"
                aria-expanded={expanded}
              >
                <p
                  className={`text-[15px] leading-relaxed text-ink-50 ${expanded ? "max-h-28 overflow-y-auto" : "line-clamp-2"}`}
                >
                  {ad.headline ? `${ad.headline} — ` : ""}
                  {ad.body || ad.description || "No copy"}
                </p>
                <span className="mt-0.5 block text-xs font-semibold text-accent-soft">
                  {expanded ? "Less" : "More"}
                </span>
              </button>
            </div>
          </>
        )}
      </div>

      <div ref={barRef} className="shrink-0 px-3 pt-2" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!ad || !hydrated}
            onClick={upvoteCurrent}
            aria-keyshortcuts="u"
            className="pressable tap inline-flex !min-h-16 items-center justify-center gap-2 rounded-2xl bg-emerald-500 text-base font-semibold text-white shadow-lg shadow-emerald-500/25 disabled:opacity-40"
          >
            <ThumbIcon up />
            Upvote
          </button>
          <button
            type="button"
            disabled={!ad}
            onClick={downvoteCurrent}
            aria-keyshortcuts="d Delete"
            className="pressable tap inline-flex !min-h-16 items-center justify-center gap-2 rounded-2xl bg-rose-500 text-base font-semibold text-white shadow-lg shadow-rose-500/25 disabled:opacity-40"
          >
            <ThumbIcon />
            Downvote
          </button>
        </div>
        <p className="mt-2 hidden text-center text-[11px] text-ink-300 sm:block">
          Arrows move · U upvote · D downvote · Z undo · Space play · M mute · Esc back
        </p>
      </div>
      <PreloadUpcoming ads={upcoming} />
    </div>
  );
}

function WatchStage({
  ad,
  muted,
  onToggleMute,
  videoRef,
  pausedByUser,
  onPrev,
  onNext,
  onTogglePlay,
}: {
  ad: Ad;
  muted: boolean;
  onToggleMute: () => void;
  videoRef: RefObject<HTMLVideoElement | null>;
  pausedByUser: MutableRefObject<boolean>;
  onPrev: () => void;
  onNext: () => void;
  onTogglePlay: () => void;
}) {
  const videos = localVideoPaths(ad);
  const videoSrc = videos[0] ?? null;
  const poster = ad.posters[0] ? posterSrc(ad.posters[0]) : null;
  const media = useMediaRetry(`${ad.brand_slug}:${ad.ad_id}`);
  const start = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || media.failed || pausedByUser.current) return;
    el.muted = muted;
    void el.play().catch(() => {});
  }, [ad.ad_id, ad.brand_slug, media.failed, media.nonce, muted, videoRef, pausedByUser]);

  return (
    <div
      className="watch-slide relative min-h-0 flex-1 touch-none select-none bg-black"
      onPointerDown={(event) => {
        if (event.button !== 0 && event.pointerType === "mouse") return;
        start.current = { x: event.clientX, y: event.clientY };
        swiped.current = false;
      }}
      onPointerUp={(event) => {
        if (!start.current) return;
        const dx = event.clientX - start.current.x;
        const dy = event.clientY - start.current.y;
        start.current = null;
        if (Math.abs(dx) < 28 && Math.abs(dy) < 28) return;
        const horizontal = Math.abs(dx) > Math.abs(dy);
        if (horizontal && Math.abs(dx) > 56) {
          swiped.current = true;
          haptic(8);
          if (dx < 0) onNext();
          else onPrev();
          return;
        }
        if (!horizontal && Math.abs(dy) > 64) {
          swiped.current = true;
          haptic(8);
          if (dy < 0) onNext();
          else onPrev();
        }
      }}
      onClick={(event) => {
        if (swiped.current) {
          swiped.current = false;
          return;
        }
        const rect = event.currentTarget.getBoundingClientRect();
        const x = event.clientX - rect.left;
        if (x < rect.width * 0.22) onPrev();
        else if (x > rect.width * 0.78) onNext();
        else if (videoSrc) onTogglePlay();
      }}
    >
      {media.failed ? (
        <div
          role="alert"
          className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center"
        >
          <p className="text-base font-semibold text-white">This creative didn&apos;t load</p>
          <p className="text-sm text-ink-200">The file was tried again and still failed.</p>
          <div className="flex gap-2">
            <button
              type="button"
              className="pressable tap rounded-full bg-white px-4 text-sm font-semibold text-ink-900"
              onClick={(event) => {
                event.stopPropagation();
                media.retry();
              }}
            >
              Retry
            </button>
            <button
              type="button"
              className="pressable tap rounded-full border border-white/15 bg-ink-700 px-4 text-sm font-semibold text-white"
              onClick={(event) => {
                event.stopPropagation();
                onNext();
              }}
            >
              Skip
            </button>
          </div>
        </div>
      ) : videoSrc ? (
        <video
          key={`${videoSrc}:${media.nonce}`}
          ref={videoRef}
          className="h-full w-full object-contain"
          src={videoSrc}
          poster={poster ?? undefined}
          autoPlay
          muted={muted}
          playsInline
          loop
          preload="auto"
          onError={() => media.fail()}
          onProgress={() => media.markProgress()}
          onLoadedData={() => media.markReady()}
        />
      ) : poster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={`${poster}:${media.nonce}`}
          src={poster}
          alt=""
          className="h-full w-full object-contain"
          onError={() => media.fail()}
          onLoad={() => media.markReady()}
        />
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-ink-300">
          No creative file
        </div>
      )}
      {videoSrc && !media.failed ? (
        <div className="absolute bottom-3 right-3 z-10">
          <MuteButton muted={muted} onToggle={onToggleMute} />
        </div>
      ) : null}
    </div>
  );
}

function PreloadUpcoming({ ads }: { ads: Ad[] }) {
  const posters = ads
    .map((ad) => (ad.posters[0] ? posterSrc(ad.posters[0]) : null))
    .filter((src): src is string => Boolean(src));
  const posterKey = posters.join("|");

  useEffect(() => {
    const links = posters.map((href) => {
      const link = document.createElement("link");
      link.rel = "preload";
      link.as = "image";
      link.href = href;
      document.head.appendChild(link);
      return link;
    });
    return () => {
      for (const link of links) link.remove();
    };
    // posterKey captures the hrefs for this render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posterKey]);

  return (
    <div className="pointer-events-none absolute h-px w-px overflow-hidden opacity-0" aria-hidden>
      {ads.map((ad, i) => {
        const src = localVideoPaths(ad)[0];
        if (!src) return null;
        return (
          <video
            key={src}
            src={src}
            preload={i === 0 ? "auto" : "metadata"}
            muted
            playsInline
          />
        );
      })}
    </div>
  );
}

function WatchSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-3" aria-hidden>
      <div className="skeleton min-h-0 flex-1 rounded-2xl" />
      <div className="skeleton h-4 w-2/3 rounded" />
      <div className="skeleton h-4 w-full rounded" />
    </div>
  );
}

function CaughtUp({
  empty,
  onExit,
  onRewind,
}: {
  empty: boolean;
  onExit: () => void;
  onRewind: () => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
      <p className="text-2xl font-semibold text-white">
        {empty ? "Nothing in this queue" : "You're caught up"}
      </p>
      <p className="mt-2 text-sm leading-relaxed text-ink-200">
        {empty
          ? "Try All, or widen the time window on the main page."
          : "That's the end of this queue."}
      </p>
      <div className="mt-5 flex w-full max-w-xs flex-col gap-2">
        {!empty ? (
          <button
            type="button"
            onClick={onRewind}
            className="pressable tap inline-flex items-center justify-center rounded-2xl border border-white/10 bg-ink-700 text-sm font-semibold text-white"
          >
            Back to the first
          </button>
        ) : null}
        <button
          type="button"
          onClick={onExit}
          className="pressable tap inline-flex items-center justify-center rounded-2xl bg-accent text-sm font-semibold text-white"
        >
          Back to the grid
        </button>
      </div>
    </div>
  );
}

function ThumbIcon({ up = false }: { up?: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden className={up ? "" : "rotate-180"}>
      <path
        fill="currentColor"
        d="M2 21h4V9H2v12zm20-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L13.17 1 6.59 7.59C6.22 7.95 6 8.45 6 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z"
      />
    </svg>
  );
}
