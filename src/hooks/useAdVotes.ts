"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  VOTES_EVENT,
  VOTES_STORAGE_KEY,
  countVotes,
  readVotes,
  voteKey,
  writeVotes,
  type VoteValue,
  type VotesMap,
} from "@/lib/votes";

/**
 * Client-only upvote store (localStorage `ad-archive-votes`).
 * Upvote toggles. Downvote is not stored here — it permanently removes the
 * creative through `/api/ads/remove`.
 */
export function useAdVotes() {
  const [votes, setVotes] = useState<VotesMap>({});
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setVotes(readVotes());
    setHydrated(true);

    const onStorage = (e: StorageEvent) => {
      if (e.key === VOTES_STORAGE_KEY) setVotes(readVotes());
    };
    const onCustom = (e: Event) => {
      const detail = (e as CustomEvent<VotesMap>).detail;
      if (detail && typeof detail === "object") setVotes(detail);
      else setVotes(readVotes());
    };

    window.addEventListener("storage", onStorage);
    window.addEventListener(VOTES_EVENT, onCustom);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(VOTES_EVENT, onCustom);
    };
  }, []);

  const persist = useCallback((next: VotesMap) => {
    setVotes(next);
    writeVotes(next);
  }, []);

  const getVote = useCallback(
    (brandSlug: string, adId: string): VoteValue | null => {
      return votes[voteKey(brandSlug, adId)] ?? null;
    },
    [votes]
  );

  /** Set vote, or pass null to clear. */
  const setVote = useCallback(
    (brandSlug: string, adId: string, value: VoteValue | null) => {
      const key = voteKey(brandSlug, adId);
      const next = { ...votes };
      if (value == null) delete next[key];
      else next[key] = value;
      persist(next);
    },
    [votes, persist]
  );

  /** Toggle upvote. Tap again to clear. */
  const upvote = useCallback(
    (brandSlug: string, adId: string) => {
      const key = voteKey(brandSlug, adId);
      const current = votes[key] ?? null;
      setVote(brandSlug, adId, current === "up" ? null : "up");
    },
    [votes, setVote]
  );

  const clearVote = useCallback(
    (brandSlug: string, adId: string) => {
      setVote(brandSlug, adId, null);
    },
    [setVote]
  );

  const upvoteCount = useMemo(() => countVotes(votes, "up"), [votes]);

  return {
    votes,
    hydrated,
    getVote,
    setVote,
    upvote,
    clearVote,
    upvoteCount,
  };
}
