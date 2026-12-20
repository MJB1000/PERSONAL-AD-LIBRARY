"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Ad } from "@/lib/types";
import { localVideoPaths, posterSrc, truncate } from "@/lib/media";
import { effectiveRunningDays, runningLabel } from "@/lib/adFilters";
import { useMutePreference } from "@/hooks/useMutePreference";
import { MuteButton } from "@/components/MuteButton";
import { ActionSheet } from "@/components/ActionSheet";
import { Toast } from "@/components/Toast";
import {
  bestCreativeMedia,
  downloadButtonLabel,
  downloadCreativeZip,
} from "@/lib/downloadCreative";
import { VoteButtons } from "@/components/VoteButtons";

const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 10;

type Props = {
  ad: Ad;
  isNew?: boolean;
  showRunning?: boolean;
};

export function AdCard({ ad, isNew = false, showRunning = false }: Props) {
  const poster = ad.posters[0] ? posterSrc(ad.posters[0]) : null;
  const videos = localVideoPaths(ad);
  const playable = Boolean(ad.has_video && videos.length > 0);
  const href = `/ads/${ad.lane}/${ad.brand_slug}/${ad.ad_id}`;
  const videoUrl = videos[0] ?? null;

  const { muted, toggleMute } = useMutePreference();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const pressTimer = useRef<number | null>(null);
  const startPos = useRef<{ x: number; y: number } | null>(null);
  const longPressed = useRef(false);
  const wantPlay = useRef(false);

  // Keep mute in sync on the element
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = muted;
  }, [muted, playing]);

  // After mounting <video>, start playback (muted for iOS)
  useEffect(() => {
    if (!playing || !wantPlay.current) return;
    const el = videoRef.current;
    if (!el) return;
    el.muted = muted;
    wantPlay.current = false;
    void el.play().catch(() => {
      /* user can tap native controls / retry */
    });
  }, [playing, muted]);

  const clearPress = useCallback(() => {
    if (pressTimer.current != null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    startPos.current = null;
  }, []);

  const openSheet = useCallback(() => {
    longPressed.current = true;
    setSheetOpen(true);
    if (typeof navigator !== "undefined" && navigator.vibrate) {
      try {
        navigator.vibrate(12);
      } catch {
        /* ignore */
      }
    }
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    longPressed.current = false;
    startPos.current = { x: e.clientX, y: e.clientY };
    pressTimer.current = window.setTimeout(openSheet, LONG_PRESS_MS);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!startPos.current) return;
    const dx = Math.abs(e.clientX - startPos.current.x);
    const dy = Math.abs(e.clientY - startPos.current.y);
    if (dx > MOVE_CANCEL_PX || dy > MOVE_CANCEL_PX) clearPress();
  };

  const onPointerUp = () => {
    clearPress();
  };

  const onPointerCancel = () => {
    clearPress();
  };

  const togglePlay = () => {
    if (longPressed.current) {
      longPressed.current = false;
      return;
    }
    if (!playable || !videoUrl) return;

    const el = videoRef.current;
    if (!playing) {
      wantPlay.current = true;
      setPlaying(true);
      return;
    }
    if (!el) return;
    if (el.paused) {
      el.muted = muted;
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setToast(label);
    } catch {
      setToast("Copy failed");
    }
  };

  const viewerUrl = () => {
    if (typeof window === "undefined") return href;
    return `${window.location.origin}${href}`;
  };

  const running = showRunning ? runningLabel(effectiveRunningDays(ad)) : null;

  return (
    <>
      <div className="group flex flex-col overflow-hidden rounded-2xl border border-white/8 bg-ink-800/80 shadow-lg shadow-black/20">
        <div
          className="relative aspect-[4/5] touch-manipulation overflow-hidden bg-ink-700 select-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onContextMenu={(e) => e.preventDefault()}
        >
          {playing && videoUrl ? (
            <video
              ref={videoRef}
              className="h-full w-full object-cover"
              playsInline
              preload="metadata"
              muted={muted}
              loop
              poster={poster ?? undefined}
              src={videoUrl}
              onEnded={() => setPlaying(false)}
              aria-label={`${ad.page_name} ad video`}
            />
          ) : poster ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={poster}
              alt=""
              className="h-full w-full object-cover"
              loading="lazy"
              draggable={false}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-ink-300">
              No poster
            </div>
          )}

          {/* Tap: play/pause when video; image-only cards navigate on media tap */}
          {playable ? (
            <button
              type="button"
              aria-label={playing ? "Pause video" : "Play video"}
              onClick={togglePlay}
              className="absolute inset-0 z-[1]"
            />
          ) : (
            <Link
              href={href}
              className="absolute inset-0 z-[1]"
              aria-label="Open ad"
              onClick={(e) => {
                if (longPressed.current) {
                  e.preventDefault();
                  longPressed.current = false;
                }
              }}
            />
          )}

          {playable && !playing ? (
            <span className="pointer-events-none absolute inset-0 z-[1] flex items-center justify-center">
              <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-black/65 text-white shadow-lg backdrop-blur-sm ring-1 ring-white/20">
                <PlayIcon large />
              </span>
            </span>
          ) : null}

          {playable ? (
            <span className="pointer-events-none absolute left-2 top-2 z-[2] inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-white backdrop-blur">
              <PlayIcon /> {playing ? "Playing" : "Play"}
            </span>
          ) : ad.has_video ? (
            <span className="pointer-events-none absolute left-2 top-2 z-[2] inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-white backdrop-blur">
              <PlayIcon /> Video
            </span>
          ) : null}

          {isNew ? (
            <span className="pointer-events-none absolute bottom-2 left-2 z-[2] rounded-full bg-accent px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow shadow-accent/40">
              New
            </span>
          ) : null}

          {ad.is_active ? (
            <span className="pointer-events-none absolute right-2 top-2 z-[2] rounded-full bg-emerald-500/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
              Live
            </span>
          ) : null}

          {playing ? (
            <div className="absolute bottom-2 right-2 z-[3]">
              <MuteButton muted={muted} onToggle={toggleMute} />
            </div>
          ) : null}
        </div>

        <div className="border-b border-white/5 px-2.5 py-2.5">
          <VoteButtons brandSlug={ad.brand_slug} adId={ad.ad_id} size="card" />
        </div>

        <Link
          href={href}
          className="flex flex-1 flex-col gap-1.5 p-3 transition active:bg-white/5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-accent-soft">
              {ad.page_name}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {ad.display_format ? (
                <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-200">
                  {ad.display_format}
                </span>
              ) : null}
              <span
                aria-hidden
                className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/5 text-ink-100"
              >
                <ChevronIcon />
              </span>
            </span>
          </div>
          {running ? <p className="text-[11px] font-medium text-ink-300">{running}</p> : null}
          {ad.headline ? (
            <p className="line-clamp-1 text-sm font-medium leading-snug text-white">
              {ad.headline}
            </p>
          ) : null}
          <p className="line-clamp-3 text-sm leading-snug text-ink-100">
            {truncate(ad.body || ad.description || "", 140)}
          </p>
          {ad.cta ? (
            <span className="mt-auto pt-1 text-xs font-medium text-ink-200">
              {ad.cta} →
            </span>
          ) : null}
        </Link>
      </div>

      <ActionSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Actions"
        items={[
          {
            label: "Copy Meta Ads Library link",
            onClick: () =>
              copyText(ad.ads_library_link, "Copied Meta link"),
          },
          {
            label: "Copy viewer link",
            onClick: () => copyText(viewerUrl(), "Copied viewer link"),
          },
          ...(bestCreativeMedia(ad)
            ? [
                {
                  label: downloadButtonLabel(ad) ?? "Download creative",
                  onClick: () => {
                    void downloadCreativeZip(ad)
                      .then(() => setToast("Download started"))
                      .catch(() => setToast("Download failed"));
                  },
                },
              ]
            : []),
        ]}
      />
      <Toast message={toast} onDone={() => setToast(null)} />
    </>
  );
}

function PlayIcon({ large = false }: { large?: boolean }) {
  const size = large ? 18 : 10;
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" aria-hidden="true">
      <path fill="currentColor" d="M2 1.5v7l6-3.5z" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      <path
        fill="currentColor"
        d="M5.2 2.5L9.7 7l-4.5 4.5-.9-.9L7.9 7 4.3 3.4z"
      />
    </svg>
  );
}
