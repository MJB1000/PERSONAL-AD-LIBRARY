"use client";

import type { Ad } from "@/lib/types";
import { runningLabel } from "@/lib/adFilters";

export function SizeBadge({ extra }: { extra: number }) {
  if (extra < 1) return null;
  return (
    <span className="pointer-events-none absolute left-2 top-2 z-10 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-semibold text-white">
      +{extra} sizes
    </span>
  );
}

/** Small "Running N days" pill. Hidden unless that sort is the one on screen. */
export function RunningBadge({
  days,
  active = true,
}: {
  days: number | null | undefined;
  active?: boolean;
}) {
  if (!active) return null;
  const label = runningLabel(days);
  if (!label) return null;
  return (
    <span className="pointer-events-none absolute bottom-2 left-2 z-10 max-w-[calc(100%-1rem)] truncate rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-white">
      {label}
    </span>
  );
}

export function VariantSwitch({
  ad,
  activeId,
  onPick,
}: {
  ad: Ad;
  activeId: string;
  onPick: (adId: string) => void;
}) {
  const variants = ad.variants ?? [];
  if (variants.length < 2) return null;
  return (
    <div className="flex gap-1 overflow-x-auto px-3 pt-2" role="group" aria-label="Sizes">
      {variants.map((variant) => {
        const on = variant.ad_id === activeId;
        return (
          <button
            key={variant.ad_id}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(variant.ad_id)}
            className={`pressable tap shrink-0 rounded-full px-3 text-xs font-semibold ${on ? "bg-white text-ink-900" : "bg-ink-700 text-ink-50"}`}
          >
            {variant.label}
          </button>
        );
      })}
    </div>
  );
}

export function groupIsLiked(
  isLiked: (brand: string, adId: string) => boolean,
  ad: { brand_slug: string; ad_id: string; variants?: { ad_id: string }[] }
): boolean {
  if (isLiked(ad.brand_slug, ad.ad_id)) return true;
  return (ad.variants ?? []).some((variant) => isLiked(ad.brand_slug, variant.ad_id));
}
