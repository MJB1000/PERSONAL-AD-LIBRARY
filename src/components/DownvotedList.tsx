"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Ad } from "@/lib/types";
import type { DownvotedAdView } from "@/lib/downvotes";
import { deletionCountdown } from "@/lib/downvotes";
import {
  DEVICE_DOWNVOTES_EVENT,
  readDeviceDownvotes,
  type DeviceDownvote,
} from "@/lib/deviceDownvotes";
import { posterSrc, truncate, formatDate } from "@/lib/media";
import { removedKey } from "@/lib/removals";
import { REMOVAL_EVENT, type RemovalEventDetail } from "@/lib/removalClient";
import { queueRestore, schedulePermanentRemoval } from "@/lib/removalQueue";
import { haptic } from "@/lib/haptics";

type Props = {
  serverAds: DownvotedAdView[];
  feedAds: Ad[];
};

export function DownvotedList({ serverAds, feedAds }: Props) {
  const router = useRouter();
  const [device, setDevice] = useState<DeviceDownvote[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [confirming, setConfirming] = useState<string | null>(null);
  const restoring = useRef(new Set<string>());

  useEffect(() => {
    const read = () => setDevice(readDeviceDownvotes());
    read();
    window.addEventListener(DEVICE_DOWNVOTES_EVENT, read);
    const tick = window.setInterval(() => setNow(Date.now()), 30_000);
    const onRestored = () => router.refresh();
    window.addEventListener("ad-archive-restored", onRestored);
    const onRemoval = (event: Event) => {
      const detail = (event as CustomEvent<RemovalEventDetail>).detail;
      if (!detail) return;
      const key = removedKey(detail.brandSlug, detail.adId);
      if (detail.phase === "rollback" && !restoring.current.has(key)) {
        setExcluded((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
      if (detail.phase === "committed") router.refresh();
    };
    window.addEventListener(REMOVAL_EVENT, onRemoval);
    return () => {
      window.removeEventListener(DEVICE_DOWNVOTES_EVENT, read);
      window.removeEventListener("ad-archive-restored", onRestored);
      window.removeEventListener(REMOVAL_EVENT, onRemoval);
      window.clearInterval(tick);
    };
  }, [router]);

  const rows = useMemo(() => {
    const map = new Map<string, DownvotedAdView>();
    for (const ad of serverAds) {
      map.set(removedKey(ad.brand_slug, ad.ad_id), ad);
    }
    for (const item of device) {
      const key = removedKey(item.brandSlug, item.adId);
      if (map.has(key)) continue;
      const ad = feedAds.find(
        (entry) => entry.brand_slug === item.brandSlug && entry.ad_id === item.adId
      );
      if (!ad) continue;
      map.set(key, { ...ad, downvoted_at: item.downvotedAt });
    }
    return [...map.values()]
      .filter((ad) => !excluded.has(removedKey(ad.brand_slug, ad.ad_id)))
      .sort((a, b) => a.downvoted_at.localeCompare(b.downvoted_at));
  }, [serverAds, device, feedAds, excluded]);

  if (rows.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-white/12 bg-ink-800/50 px-5 py-10 text-center">
        <p className="text-sm text-ink-100">
          Nothing is waiting to be deleted. Downvoted ads stay here for 24 hours.
        </p>
      </div>
    );
  }

  return (
    <ul className="space-y-3">
      {rows.map((ad) => {
        const key = removedKey(ad.brand_slug, ad.ad_id);
        const poster = ad.posters[0] ? posterSrc(ad.posters[0]) : null;
        const confirmingThis = confirming === key;
        return (
          <li
            key={key}
            className="flex gap-3 rounded-2xl border border-white/8 bg-ink-800/80 p-3"
          >
            <div className="h-20 w-16 shrink-0 overflow-hidden rounded-xl bg-ink-700">
              {poster ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={poster} alt="" className="h-full w-full object-cover" />
              ) : null}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className="truncate text-sm font-semibold text-white">{ad.page_name}</p>
                <p className="shrink-0 text-xs font-medium text-rose-200">
                  {deletionCountdown(ad.downvoted_at, now)}
                </p>
              </div>
              <p className="mt-0.5 text-xs text-ink-300">{formatDate(ad.start_date)}</p>
              <p className="mt-1 line-clamp-2 text-sm leading-snug text-ink-100">
                {truncate(ad.headline || ad.body || "", 90)}
              </p>
              {confirmingThis ? (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    className="pressable tap inline-flex flex-1 items-center justify-center rounded-xl bg-rose-500 px-3 text-sm font-semibold text-white"
                    onClick={() => {
                      haptic(20);
                      setExcluded((prev) => new Set(prev).add(key));
                      setConfirming(null);
                      schedulePermanentRemoval(ad.brand_slug, ad.ad_id);
                    }}
                  >
                    Delete now
                  </button>
                  <button
                    type="button"
                    className="pressable tap inline-flex items-center justify-center rounded-xl border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-ink-50"
                    onClick={() => setConfirming(null)}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    className="pressable tap inline-flex flex-1 items-center justify-center rounded-xl bg-emerald-500/90 px-3 text-sm font-semibold text-white"
                    onClick={() => {
                      haptic(10);
                      restoring.current.add(key);
                      setExcluded((prev) => new Set(prev).add(key));
                      queueRestore(ad.brand_slug, ad.ad_id);
                    }}
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    className="pressable tap inline-flex items-center justify-center rounded-xl border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-ink-50"
                    onClick={() => {
                      haptic(8);
                      setConfirming(key);
                    }}
                  >
                    Delete now
                  </button>
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
