"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { DownvotedAd, DownvoteSource } from "@/lib/downvotes";
import { viewerJson } from "@/lib/viewerFetch";
import { DownvoteSync } from "@/components/DownvoteSync";
import { emptyIgFilters, parseIgFilters, type IgFilters } from "@/lib/igFeed";
import { parseInsightFilters } from "@/lib/insightFilters";
import { VoteScreen } from "./VoteScreen";
import { SwipeFile } from "./SwipeFile";
import { BrandsScreen } from "./BrandsScreen";

type Tab = "vote" | "file" | "brands";

function safeSlug(value: string | null): string | null {
  if (!value) return null;
  return /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value) ? value : null;
}

export function ViewerApp() {
  const router = useRouter();
  const params = useSearchParams();
  const tabParam = params.get("tab");
  const tab: Tab = tabParam === "file" || tabParam === "brands" ? tabParam : "vote";
  const voteBrand = safeSlug(params.get("voteBrand"));
  const brand = safeSlug(params.get("brand"));
  const ad = params.get("ad");
  const sectionParam = params.get("section");
  const section = sectionParam === "downvoted" || sectionParam === "adrop" || sectionParam === "ig" ? sectionParam : "liked";
  const igFilters = pageIgFilters(params);
  const filters = { ...parseInsightFilters(params), brand: voteBrand };
  const [down, setDown] = useState<{ source: DownvoteSource; items: DownvotedAd[] } | null>(null);

  useEffect(() => {
    let cancel = false;
    void viewerJson<{ source: DownvoteSource; items: DownvotedAd[] }>("/api/ads/downvoted?keys=1")
      .then((data) => {
        if (!cancel) setDown({ source: data.source, items: data.items });
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const bottom =
      tab === "vote"
        ? "calc(env(safe-area-inset-bottom) + 4.75rem + 6.75rem)"
        : "calc(env(safe-area-inset-bottom) + 5rem)";
    root.style.setProperty("--curation-toast-bottom", bottom);
    return () => {
      root.style.removeProperty("--curation-toast-bottom");
    };
  }, [tab]);

  function go(next: Record<string, string | null>, mode: "push" | "replace" = "push") {
    const query = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(next)) {
      if (!value) query.delete(key);
      else query.set(key, value);
    }
    const href = query.toString() ? `/?${query.toString()}` : "/";
    if (mode === "push") router.push(href);
    else router.replace(href);
  }

  function setFilters(patch: Record<string, string | null>) {
    go(patch, "replace");
  }

  function setIgFilters(patch: Record<string, string | null>) {
    const next: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(patch)) {
      next[key.startsWith("ig_") ? key : `ig_${key}`] = value;
    }
    go(next, "replace");
  }

  function clearIgFilters() {
    go(
      {
        ig_q: null,
        ig_format: null,
        ig_hook: null,
        ig_angle: null,
        ig_offer: null,
        ig_collection: null,
        ig_brand: null,
        ig_product: null,
        ig_account: null,
        ig_cta: null,
        ig_code: null,
      },
      "replace"
    );
  }

  function clearFilters() {
    go(
      {
        q: null,
        voteBrand: null,
        format: null,
        from: null,
        to: null,
        hook: null,
        angle: null,
        offer: null,
      },
      "replace"
    );
  }

  async function lock() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  return (
    <div className="flex h-dvh flex-col md:flex-row">
      {down ? <DownvoteSync source={down.source} server={down.items} /> : null}
      <nav
        className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-ink-900/95 backdrop-blur-md md:static md:z-auto md:flex md:h-dvh md:w-56 md:shrink-0 md:flex-col md:border-r md:border-t-0"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        aria-label="Primary"
      >
        <div className="hidden px-4 pb-2 pt-5 md:block">
          <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-accent-soft">Creative swipe</p>
          <p className="text-base font-semibold text-white">Ad Archive</p>
        </div>
        <div className="grid grid-cols-3 md:flex md:flex-1 md:flex-col md:gap-1 md:px-3">
          <TabButton active={tab === "vote"} label="Vote" onClick={() => go({ tab: null })}>
            <VoteIcon />
          </TabButton>
          <TabButton active={tab === "file"} label="Swipe file" onClick={() => go({ tab: "file" })}>
            <FileIcon />
          </TabButton>
          <TabButton active={tab === "brands"} label="Brands" onClick={() => go({ tab: "brands" })}>
            <BrandIcon />
          </TabButton>
        </div>
        <button
          type="button"
          onClick={() => void lock()}
          className="pressable tap mx-3 mb-4 hidden items-center justify-center rounded-full border border-white/10 text-sm font-medium text-ink-100 md:inline-flex"
        >
          Lock
        </button>
      </nav>
      <main className="flex min-h-0 flex-1 flex-col">
        <div
        className="min-h-0 flex-1 overflow-y-auto pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:pb-0"
        >
          <div className={`${tab === "vote" ? "" : "h-full"} md:!pb-0`} style={{ paddingBottom: 0 }}>
            {tab === "vote" ? (
              <div className="flex flex-col">
                <div className="flex justify-end px-3 md:hidden" style={{ paddingTop: "max(0.25rem, env(safe-area-inset-top))" }}>
                  <button type="button" onClick={() => void lock()} className="pressable text-xs font-medium text-ink-300">
                    Lock
                  </button>
                </div>
                <VoteScreen
                  brand={voteBrand}
                  onBrand={(slug) => go({ voteBrand: slug }, "replace")}
                  filters={filters}
                  onFilters={setFilters}
                  onClearFilters={clearFilters}
                />
              </div>
            ) : null}
            {tab === "file" ? (
              <SwipeFile
                section={section}
                onSection={(next) =>
                  go(
                    { section: next === "liked" ? null : next },
                    "replace"
                  )
                }
                filters={filters}
                onFilters={setFilters}
                onClearFilters={clearFilters}
                igFilters={igFilters}
                onIgFilters={setIgFilters}
                onClearIgFilters={clearIgFilters}
              />
            ) : null}
            {tab === "brands" ? (
              <BrandsScreen
                brand={brand}
                adId={ad}
                onBrand={(slug) => go(slug ? { tab: "brands", brand: slug, ad: null } : { brand: null, ad: null })}
                onAd={(next) => go({ ad: next }, next ? "push" : "replace")}
                onFilters={setFilters}
              />
            ) : null}
          </div>
        </div>
      </main>
    </div>
  );
}

function pageIgFilters(params: { get(name: string): string | null }): IgFilters {
  const mapped = new URLSearchParams();
  const copy = (from: string, to: string) => {
    const value = params.get(from);
    if (value) mapped.set(to, value);
  };
  copy("ig_q", "q");
  copy("ig_format", "format");
  copy("ig_hook", "hook");
  copy("ig_angle", "angle");
  copy("ig_offer", "offer");
  copy("ig_collection", "collection");
  copy("ig_brand", "brand");
  copy("ig_product", "product");
  copy("ig_account", "account");
  copy("ig_cta", "cta");
  copy("ig_code", "code");
  return { ...emptyIgFilters(), ...parseIgFilters(mapped) };
}

function TabButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`pressable tap flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold md:flex-row md:justify-start md:gap-3 md:rounded-2xl md:px-3 md:text-sm ${active ? "text-white md:bg-white/10" : "text-ink-300"}`}
    >
      {children}
      {label}
    </button>
  );
}

function VoteIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
      <path fill="currentColor" d="M8 5v14l11-7L8 5z" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
      <path fill="currentColor" d="M4 4h7v7H4V4zm9 0h7v7h-7V4zM4 13h7v7H4v-7zm9 0h7v7h-7v-7z" />
    </svg>
  );
}

function BrandIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
      <path fill="currentColor" d="M4 6h16v2H4V6zm0 5h16v2H4v-2zm0 5h10v2H4v-2z" />
    </svg>
  );
}
