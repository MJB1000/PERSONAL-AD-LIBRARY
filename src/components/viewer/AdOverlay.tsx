"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Ad } from "@/lib/types";
import { formatDate } from "@/lib/media";
import { viewerJson } from "@/lib/viewerFetch";
import { downloadCreativeZip } from "@/lib/downloadCreative";
import { useMutePreference } from "@/hooks/useMutePreference";
import { CreativeStage } from "./CreativeStage";
import { AdropButton, TagChips, TranscriptNote } from "./InsightBits";
import { SizeBadge, VariantSwitch } from "./VariantControls";

type Props = {
  brand: string;
  adId: string;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  footer?: (ad: Ad) => ReactNode;
  onFilter?: (field: "hook" | "angle" | "offer" | "format", value: string) => void;
};

export function AdOverlay({ brand, adId, onClose, onPrev, onNext, footer, onFilter }: Props) {
  const { muted, toggleMute } = useMutePreference();
  const [ad, setAd] = useState<Ad | null>(null);
  const [playing, setPlaying] = useState<Ad | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pausedByUser = useRef(false);

  useEffect(() => {
    let cancel = false;
    setAd(null);
    setPlaying(null);
    setError(null);
    setExpanded(false);
    pausedByUser.current = false;
    void viewerJson<{ ad: Ad }>(
      `/api/ads/one?brand=${encodeURIComponent(brand)}&id=${encodeURIComponent(adId)}`
    )
      .then((data) => {
        if (!cancel) setAd(data.ad);
      })
      .catch(() => {
        if (!cancel) setError("Couldn't open this ad.");
      });
    return () => {
      cancel = true;
    };
  }, [adId, brand]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-ink-900"
      style={{
        paddingTop: "max(0.25rem, env(safe-area-inset-top))",
        paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))",
      }}
    >
      <header className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          onClick={onClose}
          className="pressable tap inline-flex items-center justify-center rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-white"
        >
          Close
        </button>
        <p className="min-w-0 flex-1 truncate text-center text-sm font-semibold text-white">
          {ad?.page_name ?? "Ad"}
        </p>
        <button
          type="button"
          disabled={!ad || busy}
          onClick={() => {
            if (!ad) return;
            setBusy(true);
            setDownloadError(null);
            void downloadCreativeZip(playing ?? ad)
              .catch(() => setDownloadError("Download failed"))
              .finally(() => setBusy(false));
          }}
          className="pressable tap inline-flex items-center justify-center rounded-full bg-accent px-3 text-sm font-semibold text-white disabled:opacity-40"
        >
          {busy ? "Preparing…" : "Download"}
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        {error ? (
          <div className="flex flex-1 items-center justify-center px-8 text-center text-sm text-ink-100">
            {error}
          </div>
        ) : !ad ? (
          <div className="skeleton mx-3 min-h-0 flex-1 rounded-2xl" />
        ) : (
          <>
            <div className="relative flex min-h-0 flex-1 flex-col">
              <CreativeStage
                ad={playing ?? ad}
                muted={muted}
                onToggleMute={toggleMute}
                videoRef={videoRef}
                pausedByUser={pausedByUser}
                onPrev={onPrev ?? (() => {})}
                onNext={onNext ?? (() => {})}
              />
              <SizeBadge extra={Math.max(0, (ad.variant_count ?? 1) - 1)} />
            </div>
            <VariantSwitch
              ad={ad}
              activeId={(playing ?? ad).ad_id}
              onPick={(nextId) => {
                if (nextId === ad.ad_id) {
                  setPlaying(null);
                  return;
                }
                void viewerJson<{ ad: Ad }>(
                  `/api/ads/one?brand=${encodeURIComponent(brand)}&id=${encodeURIComponent(nextId)}`
                )
                  .then((data) => setPlaying(data.ad))
                  .catch(() => setPlaying(null));
              }}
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
                <p className={`text-[15px] leading-relaxed text-ink-50 ${expanded ? "max-h-28 overflow-y-auto" : "line-clamp-2"}`}>
                  {ad.headline ? `${ad.headline} — ` : ""}
                  {ad.body || ad.description || "No copy"}
                </p>
              </button>
              <TagChips
                tags={ad.tags}
                onPick={onFilter ? (field, value) => onFilter(field, value) : undefined}
              />
              <TranscriptNote
                adId={ad.ad_id}
                hasTranscript={ad.has_transcript}
                transcriptEmpty={ad.transcript_empty}
              />
              <AdropButton brandSlug={ad.brand_slug} adId={ad.ad_id} />
              {downloadError ? <p className="text-xs text-rose-300">{downloadError}</p> : null}
            </div>
          </>
        )}
      </div>
      {ad && footer ? <div className="shrink-0 px-3 pt-2">{footer(ad)}</div> : null}
    </div>
  );
}
