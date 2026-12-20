"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ADROP_EVENT,
  getAdropSnapshot,
  queueAdrop,
  refreshAdrop,
  unqueueAdrop,
  type AdropSnapshot,
} from "@/lib/adropClient";

export function useAdropQueue() {
  const [snap, setSnap] = useState<AdropSnapshot>(() => getAdropSnapshot());

  useEffect(() => {
    let cancel = false;
    setSnap(getAdropSnapshot());
    if (!getAdropSnapshot().ready) {
      void refreshAdrop()
        .catch(() => {
          if (cancel) return;
          const current = getAdropSnapshot();
          current.ready = true;
          current.error = current.error ?? "Couldn't load the AD DROP queue";
          setSnap({ ...current });
        });
    }
    const onChange = () => setSnap({ ...getAdropSnapshot() });
    window.addEventListener(ADROP_EVENT, onChange);
    return () => {
      cancel = true;
      window.removeEventListener(ADROP_EVENT, onChange);
    };
  }, []);

  const queued = useCallback(
    (adId: string) => snap.items.some((item) => item.ad_id === adId && item.status === "queued"),
    [snap.items]
  );

  return {
    ...snap,
    queued,
    queue: queueAdrop,
    unqueue: unqueueAdrop,
    refresh: refreshAdrop,
  };
}
