"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { VoteButtons } from "@/components/VoteButtons";
import { useAdVotes } from "@/hooks/useAdVotes";
import {
  advanceHref,
  neighborHref,
  readBrowseList,
  type BrowseList,
} from "@/lib/browseList";
import { REMOVAL_EVENT } from "@/lib/removalClient";
import { removedKey } from "@/lib/removals";
import {
  removalHiddenKeys,
  scheduleRemoval,
  undoLatest,
} from "@/lib/removalQueue";

type Props = {
  brandSlug: string;
  adId: string;
  fallbackHref: string;
};

/**
 * Sticky downvote bar for the ad page, plus laptop shortcuts:
 * D / Delete downvote, U upvote, arrows prev/next, Z undo.
 */
export function DetailActions({ brandSlug, adId, fallbackHref }: Props) {
  const router = useRouter();
  const { upvote, hydrated } = useAdVotes();
  const barRef = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<BrowseList | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const root = document.documentElement;
    const bar = barRef.current;
    if (!bar) return;
    const apply = () => {
      const height = Math.ceil(bar.getBoundingClientRect().height);
      root.style.setProperty("--curation-toast-bottom", `${height + 8}px`);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--curation-toast-bottom");
    };
  }, []);

  useEffect(() => {
    const sync = () => {
      setList(readBrowseList());
      setHidden(removalHiddenKeys());
    };
    sync();
    window.addEventListener(REMOVAL_EVENT, sync);
    return () => window.removeEventListener(REMOVAL_EVENT, sync);
  }, [brandSlug, adId]);

  const current = { brand_slug: brandSlug, ad_id: adId };
  const prevHref = neighborHref(list, current, -1, hidden);
  const nextHref = neighborHref(list, current, 1, hidden);

  const go = useCallback(
    (dir: 1 | -1) => {
      const dest = neighborHref(
        readBrowseList(),
        { brand_slug: brandSlug, ad_id: adId },
        dir,
        removalHiddenKeys()
      );
      if (!dest) return;
      router.push(dest);
    },
    [adId, brandSlug, router]
  );

  const downvote = useCallback(() => {
    const hiddenNow = removalHiddenKeys();
    hiddenNow.add(removedKey(brandSlug, adId));
    const dest = advanceHref(
      readBrowseList(),
      { brand_slug: brandSlug, ad_id: adId },
      hiddenNow,
      fallbackHref
    );
    scheduleRemoval(brandSlug, adId);
    router.push(dest);
  }, [adId, brandSlug, fallbackHref, router]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable
        ) {
          return;
        }
      }
      const key = event.key;
      if (key === "d" || key === "D" || key === "Delete") {
        event.preventDefault();
        downvote();
        return;
      }
      if (key === "u" || key === "U") {
        event.preventDefault();
        if (hydrated) upvote(brandSlug, adId);
        return;
      }
      if (key === "z" || key === "Z") {
        event.preventDefault();
        undoLatest();
        return;
      }
      if (key === "ArrowRight" || key === "ArrowDown") {
        event.preventDefault();
        go(1);
        return;
      }
      if (key === "ArrowLeft" || key === "ArrowUp") {
        event.preventDefault();
        go(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [adId, brandSlug, downvote, go, hydrated, upvote]);

  return (
    <div
      ref={barRef}
      className="fixed inset-x-0 bottom-0 z-[45] border-t border-white/10 bg-ink-900/95 px-4 pt-3 backdrop-blur-md"
      style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto flex max-w-lg flex-col gap-2">
        <VoteButtons
          brandSlug={brandSlug}
          adId={adId}
          size="detail"
          onDownvote={downvote}
        />
        <div className="grid grid-cols-2 gap-2" aria-label="Ad navigation">
          <button
            type="button"
            onClick={() => go(-1)}
            disabled={!prevHref}
            className="tap inline-flex items-center justify-center rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-medium text-ink-100 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            onClick={() => go(1)}
            disabled={!nextHref}
            className="tap inline-flex items-center justify-center rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-medium text-ink-100 disabled:opacity-40"
          >
            Next
          </button>
        </div>
        <p className="hidden text-center text-[11px] text-ink-300 sm:block">
          D or Delete downvotes · U upvotes · arrows move · Z undoes · deletes in 24h
        </p>
      </div>
    </div>
  );
}
