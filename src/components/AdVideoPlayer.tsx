"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutePreference } from "@/hooks/useMutePreference";
import { MuteButton } from "@/components/MuteButton";
import { ActionSheet } from "@/components/ActionSheet";
import { Toast } from "@/components/Toast";

type Props = {
  sources: string[];
  poster: string | null;
  pageName: string;
  adsLibraryLink?: string;
  viewerPath?: string;
};

const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 10;

export function AdVideoPlayer({
  sources,
  poster,
  pageName,
  adsLibraryLink,
  viewerPath,
}: Props) {
  const [index, setIndex] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const src = sources[index] ?? sources[0];
  const { muted, toggleMute } = useMutePreference();

  const [sheetOpen, setSheetOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const pressTimer = useRef<number | null>(null);
  const startPos = useRef<{ x: number; y: number } | null>(null);
  const longPressed = useRef(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.load();
  }, [src]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = muted;
  }, [muted, src]);

  const clearPress = useCallback(() => {
    if (pressTimer.current != null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    startPos.current = null;
  }, []);

  const openSheet = useCallback(() => {
    if (!adsLibraryLink && !viewerPath) return;
    longPressed.current = true;
    setSheetOpen(true);
  }, [adsLibraryLink, viewerPath]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!adsLibraryLink && !viewerPath) return;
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

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setToast(label);
    } catch {
      setToast("Copy failed");
    }
  };

  if (!src) return null;

  const sheetItems = [];
  if (adsLibraryLink) {
    sheetItems.push({
      label: "Copy Meta Ads Library link",
      onClick: () => copyText(adsLibraryLink, "Copied Meta link"),
    });
  }
  if (viewerPath) {
    sheetItems.push({
      label: "Copy viewer link",
      onClick: () =>
        copyText(
          `${typeof window !== "undefined" ? window.location.origin : ""}${viewerPath}`,
          "Copied viewer link"
        ),
    });
  }

  return (
    <div className="space-y-2">
      <div
        className="relative aspect-[4/5] touch-manipulation overflow-hidden bg-black select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={clearPress}
        onPointerCancel={clearPress}
        onContextMenu={(e) => e.preventDefault()}
      >
        <video
          ref={videoRef}
          key={src}
          className="h-full w-full object-contain"
          controls
          playsInline
          preload="metadata"
          muted={muted}
          poster={poster ?? undefined}
          aria-label={`${pageName} ad video`}
        >
          <source src={src} type="video/mp4" />
        </video>
        <div className="absolute bottom-14 right-3 z-10">
          <MuteButton muted={muted} onToggle={toggleMute} />
        </div>
      </div>
      {sources.length > 1 ? (
        <div className="flex flex-wrap gap-2 px-4 pt-1">
          {sources.map((s, i) => (
            <button
              key={s}
              type="button"
              onClick={() => setIndex(i)}
              className={`tap rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                i === index
                  ? "bg-accent text-white shadow shadow-accent/30"
                  : "border border-white/10 bg-ink-700 text-ink-100 active:bg-ink-600"
              }`}
            >
              Video {i + 1}
            </button>
          ))}
        </div>
      ) : null}

      {sheetItems.length > 0 ? (
        <>
          <ActionSheet
            open={sheetOpen}
            onClose={() => setSheetOpen(false)}
            title="Copy link"
            items={sheetItems}
          />
          <Toast message={toast} onDone={() => setToast(null)} />
        </>
      ) : null}
    </div>
  );
}
