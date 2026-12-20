"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { deletionCountdown } from "@/lib/downvotes";
import { haptic } from "@/lib/haptics";
import { queueRestore } from "@/lib/removalQueue";

type Props = {
  brandSlug: string;
  adId: string;
  downvotedAt: string;
};

export function DownvoteBanner({ brandSlug, adId, downvotedAt }: Props) {
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 30_000);
    const onRestored = () => router.refresh();
    window.addEventListener("ad-archive-restored", onRestored);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener("ad-archive-restored", onRestored);
    };
  }, [router]);

  if (hidden) return null;

  return (
    <div className="mb-3 flex items-center gap-3 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-3 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-white">Downvoted</p>
        <p className="text-xs text-rose-100">{deletionCountdown(downvotedAt, now)}</p>
      </div>
      <button
        type="button"
        className="pressable tap inline-flex items-center justify-center rounded-full bg-white px-4 text-sm font-semibold text-ink-900"
        onClick={() => {
          haptic(10);
          setHidden(true);
          queueRestore(brandSlug, adId);
        }}
      >
        Restore
      </button>
    </div>
  );
}
