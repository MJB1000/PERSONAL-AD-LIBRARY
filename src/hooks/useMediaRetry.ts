"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Extra attempts after the first load fails or stalls. */
export const MEDIA_AUTO_RETRIES = 2;
/** No new bytes for this long is a failed load, not a blank frame. */
export const MEDIA_STALL_MS = 12_000;

/**
 * Retry a poster or video that errors or goes quiet, then surface a hard failure
 * so the screen can show a retry button instead of staying empty.
 */
export function useMediaRetry(identity: string) {
  const [nonce, setNonce] = useState(0);
  const [failed, setFailed] = useState(false);
  const tries = useRef(0);
  const timer = useRef<number | null>(null);
  const ready = useRef(false);

  const clearTimer = useCallback(() => {
    if (timer.current != null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const fail = useCallback(() => {
    if (ready.current) return;
    clearTimer();
    if (tries.current < MEDIA_AUTO_RETRIES) {
      tries.current += 1;
      setNonce((n) => n + 1);
      return;
    }
    setFailed(true);
  }, [clearTimer]);

  const markProgress = useCallback(() => {
    if (ready.current || failed) return;
    clearTimer();
    timer.current = window.setTimeout(() => fail(), MEDIA_STALL_MS);
  }, [clearTimer, fail, failed]);

  const markReady = useCallback(() => {
    ready.current = true;
    clearTimer();
  }, [clearTimer]);

  const retry = useCallback(() => {
    ready.current = false;
    tries.current = 0;
    setFailed(false);
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    ready.current = false;
    tries.current = 0;
    setFailed(false);
    setNonce(0);
    return () => clearTimer();
  }, [identity, clearTimer]);

  useEffect(() => {
    if (failed || ready.current) return;
    const id = window.setTimeout(() => fail(), MEDIA_STALL_MS);
    timer.current = id;
    return () => {
      window.clearTimeout(id);
      if (timer.current === id) timer.current = null;
    };
  }, [identity, nonce, failed, fail]);

  return { nonce, failed, fail, markProgress, markReady, retry };
}
