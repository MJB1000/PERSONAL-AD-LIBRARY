"use client";

import { useEffect, useState } from "react";
import {
  CURATION_EVENT,
  dismissCurationMessage,
  getCurationSnapshot,
  initRemovalQueue,
  undoRemoval,
  UNDO_MS,
  type CurationSnapshot,
} from "@/lib/removalQueue";

const EMPTY: CurationSnapshot = {
  pending: null,
  deletedCount: 0,
  error: null,
  notice: null,
};

/** Undo bar, delete failures, and the session "N deleted" count. */
export function CurationToaster() {
  const [snap, setSnap] = useState<CurationSnapshot>(EMPTY);

  useEffect(() => {
    initRemovalQueue();
    setSnap(getCurationSnapshot());
    const onCuration = (event: Event) => {
      const detail = (event as CustomEvent<CurationSnapshot>).detail;
      if (detail) setSnap(detail);
      else setSnap(getCurationSnapshot());
    };
    window.addEventListener(CURATION_EVENT, onCuration);
    return () => window.removeEventListener(CURATION_EVENT, onCuration);
  }, []);

  const { pending, deletedCount, error, notice } = snap;
  if (!pending && !error && !notice && deletedCount === 0) return null;

  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-[60] flex flex-col items-center gap-2 px-4"
      style={{
        bottom:
          "var(--curation-toast-bottom, max(0.75rem, env(safe-area-inset-bottom)))",
      }}
    >
      {error ? (
        <div
          role="alert"
          className="pointer-events-auto w-full max-w-lg rounded-2xl bg-rose-600 px-4 py-3 text-sm font-medium text-white shadow-xl shadow-black/40"
        >
          <p>{error}</p>
          <button
            type="button"
            onClick={dismissCurationMessage}
            className="tap mt-2 inline-flex items-center justify-center rounded-full bg-white/15 px-4 text-sm font-semibold"
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="pointer-events-auto w-full max-w-lg rounded-2xl bg-amber-100 px-4 py-3 text-sm font-medium text-ink-900 shadow-xl"
        >
          <p>{notice}</p>
          <button
            type="button"
            onClick={dismissCurationMessage}
            className="tap mt-2 inline-flex items-center justify-center rounded-full bg-ink-900/10 px-4 text-sm font-semibold"
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {pending ? (
        <div
          key={`${pending.brandSlug}:${pending.adId}:${pending.expiresAt}`}
          role="status"
          aria-live="polite"
          className="pointer-events-auto relative w-full max-w-lg overflow-hidden rounded-2xl border border-white/10 bg-ink-700 shadow-xl shadow-black/40"
        >
          <div
            className="pointer-events-none absolute inset-y-0 left-0 w-full origin-left bg-rose-500/30"
            style={{ animation: `removal-countdown ${UNDO_MS}ms linear forwards` }}
          />
          <div className="relative flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">
                {pending.kind === "remove" ? "Deleting" : "Downvoted"}
              </p>
              <p className="text-xs text-ink-100">
                {pending.kind === "remove"
                  ? "Undo before it's gone for good"
                  : deletedCount > 0
                    ? `${deletedCount} downvoted · deletes in 24h`
                    : "Undo · deletes in 24h"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => undoRemoval(pending.brandSlug, pending.adId)}
              className="tap inline-flex !min-h-12 min-w-24 items-center justify-center rounded-full bg-white px-4 text-sm font-semibold text-ink-900"
            >
              Undo
            </button>
          </div>
        </div>
      ) : deletedCount > 0 ? (
        <div
          role="status"
          className="self-end rounded-full bg-ink-700/95 px-3 py-1.5 text-xs font-semibold tabular-nums text-ink-50 shadow-lg ring-1 ring-white/10"
        >
          {deletedCount} downvoted
        </div>
      ) : null}
    </div>
  );
}
