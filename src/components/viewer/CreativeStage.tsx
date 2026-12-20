"use client";

import { useEffect, useRef, type MutableRefObject, type RefObject } from "react";
import type { Ad } from "@/lib/types";
import { localVideoPaths, posterSrc } from "@/lib/media";
import { haptic } from "@/lib/haptics";
import { MuteButton } from "@/components/MuteButton";
import { useMediaRetry } from "@/hooks/useMediaRetry";

type Props = {
  ad: Ad;
  muted: boolean;
  onToggleMute: () => void;
  videoRef: RefObject<HTMLVideoElement | null>;
  pausedByUser: MutableRefObject<boolean>;
  onPrev: () => void;
  onNext: () => void;
  /** Fixed frame so the creative stays dominant. The page scrolls instead of shrinking this. */
  frameHeight?: string;
};

export function CreativeStage({
  ad,
  muted,
  onToggleMute,
  videoRef,
  pausedByUser,
  onPrev,
  onNext,
  frameHeight,
}: Props) {
  const videos = localVideoPaths(ad);
  const videoUrl = videos[0] ?? null;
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

  function togglePlay() {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      pausedByUser.current = false;
      void el.play().catch(() => {});
    } else {
      pausedByUser.current = true;
      el.pause();
    }
  }

  const framed = Boolean(frameHeight);
  const mediaClass = framed
    ? "absolute inset-0 h-full w-full object-contain"
    : "h-full w-full object-contain";

  return (
    <div
      data-vote-media={framed ? "true" : undefined}
      className={
        framed
          ? "watch-slide relative w-full shrink-0 touch-none select-none overflow-hidden bg-black"
          : "watch-slide relative min-h-0 flex-1 touch-none select-none bg-black"
      }
      style={framed ? { height: frameHeight, minHeight: frameHeight } : undefined}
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
        else if (videoUrl) togglePlay();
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
      ) : videoUrl ? (
        <video
          key={`${videoUrl}:${media.nonce}`}
          ref={videoRef}
          className={mediaClass}
          src={videoUrl}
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
          className={mediaClass}
          onError={() => media.fail()}
          onLoad={() => media.markReady()}
        />
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-ink-300">
          No creative file
        </div>
      )}
      {videoUrl && !media.failed ? (
        <div className="absolute bottom-3 right-3 z-10">
          <MuteButton muted={muted} onToggle={onToggleMute} />
        </div>
      ) : null}
    </div>
  );
}

export function PreloadUpcoming({ ads }: { ads: Ad[] }) {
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
