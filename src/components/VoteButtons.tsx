"use client";

import { useAdVotes } from "@/hooks/useAdVotes";
import { haptic } from "@/lib/haptics";
import { scheduleRemoval } from "@/lib/removalQueue";

type Size = "card" | "detail";

type Props = {
  brandSlug: string;
  adId: string;
  /** card = under the poster; detail = sticky bar on the ad page */
  size?: Size;
  className?: string;
  /**
   * Detail view passes this so a downvote can advance to the next ad.
   * When set, the caller owns scheduling the removal.
   */
  onDownvote?: () => void;
};

/**
 * Upvote stays on this device. Downvote hides the creative immediately and
 * deletes it for everyone after a short undo window.
 */
export function VoteButtons({
  brandSlug,
  adId,
  size = "card",
  className = "",
  onDownvote,
}: Props) {
  const { getVote, upvote, hydrated } = useAdVotes();
  const vote = hydrated ? getVote(brandSlug, adId) : null;
  const detail = size === "detail";

  const upClass = vote === "up"
    ? "bg-emerald-500/90 text-white shadow-lg shadow-emerald-500/25 ring-1 ring-emerald-300/40"
    : "border border-white/10 bg-ink-700 text-ink-100 active:bg-ink-600";

  function downvote() {
    if (onDownvote) onDownvote();
    else scheduleRemoval(brandSlug, adId);
  }

  return (
    <div
      className={`flex items-stretch gap-2 ${className}`}
      role="group"
      aria-label="Vote on this ad"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label={vote === "up" ? "Clear upvote" : "Upvote"}
        aria-pressed={vote === "up"}
        aria-keyshortcuts={detail ? "u" : undefined}
        disabled={!hydrated}
        onClick={() => {
          haptic(10);
          upvote(brandSlug, adId);
        }}
        className={`pressable tap inline-flex shrink-0 items-center justify-center gap-1.5 rounded-2xl px-3 text-sm font-semibold transition disabled:opacity-50 ${
          detail ? "!min-h-14" : "!min-h-12"
        } ${upClass}`}
      >
        <ThumbUpIcon />
        <span>{detail ? "Upvote" : "Up"}</span>
      </button>
      <button
        type="button"
        aria-label="Downvote. Deletes after 24 hours"
        aria-keyshortcuts={detail ? "d Delete" : undefined}
        onClick={() => {
          haptic(16);
          downvote();
        }}
        className={`pressable tap inline-flex flex-1 items-center justify-center gap-2 rounded-2xl bg-rose-500 font-semibold text-white shadow-lg shadow-rose-500/30 transition active:bg-rose-600 ${
          detail ? "!min-h-14 text-base" : "!min-h-12 text-sm"
        }`}
      >
        <ThumbDownIcon />
        <span>Downvote</span>
      </button>
    </div>
  );
}

function ThumbUpIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M2 21h4V9H2v12zm20-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L13.17 1 6.59 7.59C6.22 7.95 6 8.45 6 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z"
      />
    </svg>
  );
}

function ThumbDownIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M22 3h-4v12h4V3zM2 14c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L10.83 23l6.59-6.59c.36-.36.58-.86.58-1.41V5c0-1.1-.9-2-2-2H7c-.83 0-1.54.5-1.84 1.22L2.14 11.27c-.09.23-.14.47-.14.73v2z"
      />
    </svg>
  );
}
