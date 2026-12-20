"use client";

import { useMemo } from "react";
import type { Ad } from "@/lib/types";
import { AdCard } from "@/components/AdCard";
import { useNewAds } from "@/hooks/useNewAds";

export function AdGrid({ ads, showRunning = false }: { ads: Ad[]; showRunning?: boolean }) {
  const refs = useMemo(
    () => ads.map((a) => ({ ad_id: a.ad_id, start_date: a.start_date })),
    [ads]
  );
  const newIds = useNewAds(refs);

  return (
    <div className="grid grid-cols-2 gap-3 [overflow-anchor:none] sm:grid-cols-3 lg:grid-cols-4">
      {ads.map((ad) => (
        <AdCard
          key={`${ad.brand_slug}-${ad.ad_id}`}
          ad={ad}
          isNew={newIds.has(ad.ad_id)}
          showRunning={showRunning}
        />
      ))}
    </div>
  );
}
