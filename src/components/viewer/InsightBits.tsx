"use client";

import { useState } from "react";
import type { Ad } from "@/lib/types";
import { viewerJson } from "@/lib/viewerFetch";
import { useAdropQueue } from "@/hooks/useAdropQueue";
import { Toast } from "@/components/Toast";

type Tags = NonNullable<Ad["tags"]>;

export function TagChips({
  tags,
  onPick,
}: {
  tags: Tags | null | undefined;
  onPick?: (field: "hook" | "angle" | "offer" | "format", value: string) => void;
}) {
  if (!tags) return null;
  const chips: { field: "hook" | "angle" | "offer" | "format"; value: string }[] = [];
  if (tags.hook) chips.push({ field: "hook", value: tags.hook });
  for (const angle of tags.angles) chips.push({ field: "angle", value: angle });
  for (const offer of tags.offer) {
    if (offer !== "none") chips.push({ field: "offer", value: offer });
  }
  if (tags.production === "ugc") chips.push({ field: "format", value: "ugc" });
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {chips.map((chip) => {
        const label = chip.value === "ugc" ? "UGC" : chip.value;
        if (!onPick) {
          return (
            <span key={`${chip.field}:${chip.value}`} className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-ink-100">
              {label}
            </span>
          );
        }
        return (
          <button
            key={`${chip.field}:${chip.value}`}
            type="button"
            onClick={() => onPick(chip.field, chip.value)}
            className="pressable tap rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-ink-100"
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

export function TranscriptNote({
  adId,
  hasTranscript,
  transcriptEmpty,
}: {
  adId: string;
  hasTranscript?: boolean;
  transcriptEmpty?: boolean | null;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (transcriptEmpty === true) {
    return <p className="text-xs text-ink-300">No speech (music only)</p>;
  }
  if (!hasTranscript) return null;

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (!next || text || error) return;
          void viewerJson<{ transcript: string }>(`/api/ads/transcript?ad=${encodeURIComponent(adId)}`)
            .then((data) => setText(data.transcript))
            .catch(() => setError("Couldn't load the transcript."));
        }}
        className="text-xs font-semibold text-accent-soft"
      >
        {open ? "Hide transcript" : "Transcript"}
      </button>
      {open ? (
        <div className="mt-1 max-h-32 overflow-y-auto rounded-xl bg-black/30 px-3 py-2 text-sm leading-relaxed text-ink-50">
          {error ? error : text == null ? "Loading…" : text}
        </div>
      ) : null}
    </div>
  );
}

export function AdropButton({ brandSlug, adId }: { brandSlug: string; adId: string }) {
  const adrop = useAdropQueue();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const queued = adrop.queued(adId);

  async function queue() {
    setBusy(true);
    try {
      await adrop.queue(brandSlug, adId, note);
      setOpen(false);
      setNote("");
    } catch {
      setToast("Couldn't queue for AD DROP");
    } finally {
      setBusy(false);
    }
  }

  async function unqueue() {
    setBusy(true);
    try {
      await adrop.unqueue(adId);
    } catch {
      setToast("Couldn't update the AD DROP queue");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {queued ? (
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-accent/20 px-2.5 py-1 text-[11px] font-semibold text-accent-soft">Queued for AD DROP</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void unqueue()}
            className="pressable tap text-xs font-semibold text-ink-100 disabled:opacity-50"
          >
            Un-queue
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Send to AD DROP"
          className="pressable tap inline-flex h-8 items-center justify-center rounded-full border border-white/10 bg-ink-700 px-3 text-xs font-semibold text-white"
        >
          AD DROP
        </button>
      )}
      {open ? (
        <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center">
          <button type="button" className="absolute inset-0 bg-black/60" aria-label="Close" onClick={() => setOpen(false)} />
          <div
            role="dialog"
            aria-label="Send to AD DROP"
            className="relative w-full max-w-md rounded-t-3xl bg-ink-800 p-4 sm:rounded-3xl"
            style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
          >
            <p className="text-base font-semibold text-white">Send to AD DROP</p>
            <label className="mt-3 block text-xs font-medium text-ink-200">
              Note
              <textarea
                value={note}
                maxLength={500}
                rows={4}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Optional note"
                className="mt-1 w-full resize-none rounded-2xl border border-white/10 bg-ink-900 px-3 py-2 text-sm text-white outline-none placeholder:text-ink-300 focus:border-accent"
              />
            </label>
            <p className="mt-1 text-right text-[11px] tabular-nums text-ink-300">{note.trim().length}/500</p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void queue()}
              className="pressable tap mt-3 inline-flex w-full items-center justify-center rounded-2xl bg-accent text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? "Queueing…" : "Queue for AD DROP"}
            </button>
          </div>
        </div>
      ) : null}
      <Toast message={toast} onDone={() => setToast(null)} />
    </>
  );
}

export function applyTagFilter(
  field: "hook" | "angle" | "offer" | "format",
  value: string
): Record<string, string | null> {
  if (field === "format") return { format: value };
  return { [field]: value };
}
