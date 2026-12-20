import Link from "next/link";
import type { Brand } from "@/lib/types";

const LANE = "creative-swipe";

type Chip = {
  slug: string;
  name: string;
  count: number;
  awaiting: boolean;
};

export function BrandChips({
  navBrands,
  adCounts,
  activeSlug,
}: {
  navBrands: Brand[];
  adCounts: Record<string, number>;
  activeSlug?: string;
}) {
  const chips: Chip[] = navBrands.map((b) => {
    const count = adCounts[b.slug] ?? 0;
    return {
      slug: b.slug,
      name: b.name,
      count,
      awaiting: count === 0,
    };
  });

  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-1">
      <div className="flex w-max gap-2">
        <Link
          href="/"
          className={`tap inline-flex shrink-0 items-center rounded-full px-3.5 text-sm font-medium transition ${
            !activeSlug
              ? "bg-accent text-white shadow-lg shadow-accent/25"
              : "border border-white/10 bg-ink-700 text-ink-100 active:bg-ink-600"
          }`}
        >
          All
        </Link>
        {chips.map((c) => (
          <Link
            key={c.slug}
            href={`/ads/${LANE}/${c.slug}`}
            className={`tap inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition ${
              activeSlug === c.slug
                ? "bg-accent text-white shadow-lg shadow-accent/25"
                : c.awaiting
                  ? "border border-dashed border-white/15 bg-ink-800/60 text-ink-200"
                  : "border border-white/10 bg-ink-700 text-ink-100 active:bg-ink-600"
            }`}
          >
            <span>{c.name}</span>
            {c.awaiting ? (
              <span className="rounded-full bg-white/5 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-200">
                awaiting
              </span>
            ) : (
              <span className="rounded-full bg-black/25 px-1.5 py-0.5 text-[10px] tabular-nums">
                {c.count}
              </span>
            )}
          </Link>
        ))}
      </div>
    </div>
  );
}
