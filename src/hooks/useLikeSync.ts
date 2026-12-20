"use client";

import { useCallback, useEffect, useState } from "react";
import {
  LIKES_EVENT,
  bootLikes,
  getLikeSnapshot,
  isLiked as likedNow,
  likeAd,
  unlikeAd,
  type LikeSnapshot,
} from "@/lib/likeClient";

export function useLikeSync() {
  const [snap, setSnap] = useState<LikeSnapshot>(() => getLikeSnapshot());

  useEffect(() => {
    bootLikes();
    setSnap(getLikeSnapshot());
    const onChange = () => setSnap(getLikeSnapshot());
    window.addEventListener(LIKES_EVENT, onChange);
    return () => window.removeEventListener(LIKES_EVENT, onChange);
  }, []);

  const isLiked = useCallback(
    (brandSlug: string, adId: string) => likedNow(brandSlug, adId),
    // snap.likes is the subscription; likedNow reads the same store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snap.likes]
  );

  return {
    ...snap,
    isLiked,
    like: likeAd,
    unlike: unlikeAd,
  };
}
