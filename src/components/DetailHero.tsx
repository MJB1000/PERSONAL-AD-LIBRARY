"use client";

import { useCallback, useRef, useState } from "react";
import { ActionSheet } from "@/components/ActionSheet";
import { Toast } from "@/components/Toast";

const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 10;

type Props = {
  poster: string | null;
  pageName: string;
  adsLibraryLink: string;
  viewerPath: string;
};

export function DetailHero({
  poster,
  pageName,
  adsLibraryLink,
  viewerPath,
}: Props) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const pressTimer = useRef<number | null>(null);
  const startPos = useRef<{ x: number; y: number } | null>(null);

  const clearPress = useCallback(() => {
    if (pressTimer.current != null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    startPos.current = null;
  }, []);

  const openSheet = useCallback(() => {
    setSheetOpen(true);
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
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

  return (
    <>
      <div
        className="relative aspect-[4/5] touch-manipulation bg-ink-700 select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={clearPress}
        onPointerCancel={clearPress}
        onContextMenu={(e) => e.preventDefault()}
      >
        {poster ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={poster}
            alt={`${pageName} ad poster`}
            className="h-full w-full object-cover"
            draggable={false}
          />
        ) : null}
      </div>
      <ActionSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Copy link"
        items={[
          {
            label: "Copy Meta Ads Library link",
            onClick: () => copyText(adsLibraryLink, "Copied Meta link"),
          },
          {
            label: "Copy viewer link",
            onClick: () =>
              copyText(
                `${window.location.origin}${viewerPath}`,
                "Copied viewer link"
              ),
          },
        ]}
      />
      <Toast message={toast} onDone={() => setToast(null)} />
    </>
  );
}
