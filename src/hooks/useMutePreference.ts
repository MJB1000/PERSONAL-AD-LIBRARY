"use client";

import { useCallback, useEffect, useState } from "react";

export const MUTE_KEY = "ad-archive-mute";
const MUTE_EVENT = "ad-archive-mute-change";

export function readMute(): boolean {
  if (typeof window === "undefined") return true;
  const v = localStorage.getItem(MUTE_KEY);
  if (v === null) return true; // default muted on first visit
  return v !== "0";
}

export function writeMute(muted: boolean) {
  localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  window.dispatchEvent(new CustomEvent(MUTE_EVENT, { detail: muted }));
}

/** Sticky mute preference shared across inline + detail players. */
export function useMutePreference() {
  const [muted, setMutedState] = useState(true);

  useEffect(() => {
    setMutedState(readMute());

    const onStorage = (e: StorageEvent) => {
      if (e.key === MUTE_KEY) setMutedState(e.newValue !== "0");
    };
    const onCustom = (e: Event) => {
      setMutedState((e as CustomEvent<boolean>).detail);
    };

    window.addEventListener("storage", onStorage);
    window.addEventListener(MUTE_EVENT, onCustom);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(MUTE_EVENT, onCustom);
    };
  }, []);

  const setMuted = useCallback((next: boolean) => {
    writeMute(next);
    setMutedState(next);
  }, []);

  const toggleMute = useCallback(() => {
    setMuted(!muted);
  }, [muted, setMuted]);

  return { muted, setMuted, toggleMute };
}
