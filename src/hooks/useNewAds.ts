"use client";

import { useEffect, useMemo, useState } from "react";

const LAST_OPEN_KEY = "ad-archive-last-open";
const SEEN_IDS_KEY = "ad-archive-seen-ids";

type AdRef = { ad_id: string; start_date: string | null };

function readSeenIds(): string[] {
  try {
    const raw = localStorage.getItem(SEEN_IDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

/**
 * Returns ad_ids that are "new since last open".
 * First visit: empty set (no noise). After paint, updates lastOpen + seen ids
 * so badges still show for THIS visit.
 */
export function useNewAds(ads: AdRef[]): Set<string> {
  const [newIds, setNewIds] = useState<Set<string>>(() => new Set());

  // Stable fingerprint so effect doesn't thrash on new array identity
  const fingerprint = useMemo(
    () =>
      ads
        .map((a) => `${a.ad_id}:${a.start_date ?? ""}`)
        .sort()
        .join("|"),
    [ads]
  );

  useEffect(() => {
    if (typeof window === "undefined" || ads.length === 0) return;

    const lastOpenAt = localStorage.getItem(LAST_OPEN_KEY);
    const seenIds = readSeenIds();
    const seenSet = new Set(seenIds);
    const news = new Set<string>();

    if (lastOpenAt) {
      const lastMs = new Date(lastOpenAt).getTime();
      for (const ad of ads) {
        if (!seenSet.has(ad.ad_id)) {
          news.add(ad.ad_id);
          continue;
        }
        if (ad.start_date) {
          const startMs = new Date(ad.start_date).getTime();
          if (!Number.isNaN(startMs) && startMs > lastMs) {
            news.add(ad.ad_id);
          }
        }
      }
    }
    // First visit (no lastOpenAt): leave news empty

    setNewIds(news);

    // Persist baseline after delay so badges remain visible this visit
    const timer = window.setTimeout(() => {
      const merged = Array.from(
        new Set([...seenIds, ...ads.map((a) => a.ad_id)])
      );
      localStorage.setItem(LAST_OPEN_KEY, new Date().toISOString());
      localStorage.setItem(SEEN_IDS_KEY, JSON.stringify(merged));
    }, 2000);

    return () => window.clearTimeout(timer);
    // fingerprint captures ads content
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fingerprint]);

  return newIds;
}
