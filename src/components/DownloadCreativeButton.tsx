"use client";

import { useState } from "react";
import type { Ad } from "@/lib/types";
import {
  bestCreativeMedia,
  downloadButtonLabel,
  downloadCreativeZip,
} from "@/lib/downloadCreative";

type Props = {
  ad: Ad;
  /** Visual weight: primary accent vs secondary outline */
  variant?: "primary" | "secondary";
  className?: string;
};

export function DownloadCreativeButton({
  ad,
  variant = "primary",
  className = "",
}: Props) {
  const media = bestCreativeMedia(ad);
  const label = downloadButtonLabel(ad);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!media || !label) return null;

  const base =
    variant === "primary"
      ? "bg-accent text-white shadow-lg shadow-accent/30 active:bg-accent-muted"
      : "border border-white/10 bg-ink-700 font-medium text-ink-100 active:bg-ink-600";

  return (
    <div className={className}>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setError(null);
          setBusy(true);
          try {
            await downloadCreativeZip(ad);
          } catch {
            setError("Download failed");
          } finally {
            setBusy(false);
          }
        }}
        className={`tap flex w-full items-center justify-center gap-2 rounded-full px-4 text-sm font-semibold disabled:opacity-60 ${base}`}
      >
        <DownloadIcon />
        {busy ? "Preparing…" : label}
      </button>
      {error ? (
        <p className="mt-1 text-center text-xs text-red-300">{error}</p>
      ) : (
        <p className="mt-1 text-center text-[11px] text-ink-300">
          ZIP with {media.kind === "video" ? "video" : "image"} + copy.txt
        </p>
      )}
    </div>
  );
}

function DownloadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <path
        fill="currentColor"
        d="M7 1.5a.75.75 0 0 1 .75.75v5.19l1.72-1.72a.75.75 0 1 1 1.06 1.06l-3 3a.75.75 0 0 1-1.06 0l-3-3a.75.75 0 0 1 1.06-1.06l1.72 1.72V2.25A.75.75 0 0 1 7 1.5ZM2.5 10.5a.75.75 0 0 1 .75.75v.5h7.5v-.5a.75.75 0 0 1 1.5 0v.5A1.75 1.75 0 0 1 10.5 13h-7A1.75 1.75 0 0 1 1.75 11.75v-.5a.75.75 0 0 1 .75-.75Z"
      />
    </svg>
  );
}
