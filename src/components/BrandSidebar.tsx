"use client";

import Link from "next/link";
import type { Brand } from "@/lib/types";

const LANE = "creative-swipe";

export type BrandNavItem = {
  slug: string;
  name: string;
  count: number;
  awaiting: boolean;
};

type Props = {
  navBrands: Brand[];
  counts: Record<string, number>;
  /** null = All */
  activeSlug: string | null;
  /**
   * filter = in-place (home). navigate = route to brand pages.
   */
  mode: "filter" | "navigate";
  onSelect?: (slug: string | null) => void;
  /** Total ads currently in scope (all brands, after window/type). */
  allCount: number;
};

function buildItems(
  navBrands: Brand[],
  counts: Record<string, number>
): BrandNavItem[] {
  return navBrands.map((b) => {
    const count = counts[b.slug] ?? 0;
    return {
      slug: b.slug,
      name: b.name,
      count,
      awaiting: count === 0,
    };
  });
}

function BrandButton({
  active,
  awaiting,
  children,
  onClick,
  href,
}: {
  active: boolean;
  awaiting?: boolean;
  children: React.ReactNode;
  onClick?: () => void;
  href?: string;
}) {
  const cls = `tap flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium transition ${
    active
      ? "bg-accent text-white shadow-lg shadow-accent/25"
      : awaiting
        ? "border border-dashed border-white/15 bg-ink-800/60 text-ink-200"
        : "border border-transparent text-ink-100 hover:bg-ink-700/80 active:bg-ink-600"
  }`;

  if (href) {
    return (
      <Link href={href} className={cls}>
        {children}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={cls}>
      {children}
    </button>
  );
}

function ChipButton({
  active,
  awaiting,
  children,
  onClick,
  href,
}: {
  active: boolean;
  awaiting?: boolean;
  children: React.ReactNode;
  onClick?: () => void;
  href?: string;
}) {
  const cls = `tap inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition ${
    active
      ? "bg-accent text-white shadow-lg shadow-accent/25"
      : awaiting
        ? "border border-dashed border-white/15 bg-ink-800/60 text-ink-200"
        : "border border-white/10 bg-ink-700 text-ink-100 active:bg-ink-600"
  }`;
  if (href) {
    return (
      <Link href={href} className={cls}>
        {children}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={cls}>
      {children}
    </button>
  );
}

export function BrandSidebar({
  navBrands,
  counts,
  activeSlug,
  mode,
  onSelect,
  allCount,
}: Props) {
  const items = buildItems(navBrands, counts);

  const allHref = mode === "navigate" ? "/" : undefined;
  const brandHref = (slug: string) =>
    mode === "navigate" ? `/ads/${LANE}/${slug}` : undefined;

  const select = (slug: string | null) => {
    if (mode === "filter" && onSelect) onSelect(slug);
  };

  return (
    <>
      {/* Desktop / tablet: sticky left rail */}
      <aside className="hidden w-52 shrink-0 md:block lg:w-56">
        <nav
          aria-label="Brands"
          className="sticky top-[4.5rem] max-h-[calc(100dvh-5rem)] space-y-1 overflow-y-auto rounded-2xl border border-white/8 bg-ink-800/60 p-2"
        >
          <p className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-ink-300">
            Brands
          </p>
          <BrandButton
            active={activeSlug == null}
            href={allHref}
            onClick={() => select(null)}
          >
            <span>All</span>
            <span className="rounded-full bg-black/25 px-1.5 py-0.5 text-[10px] tabular-nums">
              {allCount}
            </span>
          </BrandButton>
          {items.map((c) => (
            <BrandButton
              key={c.slug}
              active={activeSlug === c.slug}
              awaiting={c.awaiting}
              href={brandHref(c.slug)}
              onClick={() => select(c.slug)}
            >
              <span className="truncate">{c.name}</span>
              {c.awaiting ? (
                <span className="shrink-0 rounded-full bg-white/5 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-200">
                  —
                </span>
              ) : (
                <span className="shrink-0 rounded-full bg-black/25 px-1.5 py-0.5 text-[10px] tabular-nums">
                  {c.count}
                </span>
              )}
            </BrandButton>
          ))}
        </nav>
      </aside>

      {/* Phone: horizontal brand strip */}
      <div className="-mx-4 mb-1 overflow-x-auto px-4 md:hidden">
        <div
          className="flex w-max gap-2"
          role="group"
          aria-label="Brands"
        >
          <ChipButton
            active={activeSlug == null}
            href={allHref}
            onClick={() => select(null)}
          >
            <span>All</span>
            <span className="rounded-full bg-black/25 px-1.5 py-0.5 text-[10px] tabular-nums">
              {allCount}
            </span>
          </ChipButton>
          {items.map((c) => (
            <ChipButton
              key={c.slug}
              active={activeSlug === c.slug}
              awaiting={c.awaiting}
              href={brandHref(c.slug)}
              onClick={() => select(c.slug)}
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
            </ChipButton>
          ))}
        </div>
      </div>
    </>
  );
}
