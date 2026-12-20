"use client";

import { useEffect, useMemo } from "react";
import type { DownvoteSource, DownvotedAd } from "@/lib/downvotes";
import {
  readDeviceDownvotes,
  replayPlan,
  writeDeviceDownvotes,
  type DeviceDownvote,
} from "@/lib/deviceDownvotes";
import { replayDownvote } from "@/lib/removalQueue";

type Props = {
  source: DownvoteSource;
  server: DownvotedAd[];
};

/**
 * Keeps a copy of the downvote list on this phone.
 * If the server file is missing or corrupt, those rows are sent again.
 */
export function DownvoteSync({ source, server }: Props) {
  const signature = useMemo(
    () =>
      `${source}:${server
        .map((item) => `${item.brand_slug}:${item.ad_id}@${item.downvoted_at}`)
        .join("|")}`,
    [server, source]
  );

  useEffect(() => {
    const local = readDeviceDownvotes();
    const replay = replayPlan(source, local);
    if (replay.length === 0) {
      const next: DeviceDownvote[] = server.map((item) => ({
        brandSlug: item.brand_slug,
        adId: item.ad_id,
        downvotedAt: item.downvoted_at,
      }));
      writeDeviceDownvotes(next);
      return;
    }
    for (const item of replay) {
      replayDownvote(item.brandSlug, item.adId, item.downvotedAt);
    }
  }, [signature, server, source]);

  return null;
}
