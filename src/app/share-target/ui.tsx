"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { parseIgUrl } from "@/lib/igUrl";
import { viewerJson } from "@/lib/viewerFetch";

export function ShareTarget() {
  const params = useSearchParams();
  const url = params.get("url") ?? "";
  const text = params.get("text") ?? "";
  const title = params.get("title") ?? "";
  const parsed = parseIgUrl(url) ?? parseIgUrl(text) ?? parseIgUrl(title);
  const [note, setNote] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!parsed) return;
    setBusy(true);
    setError(null);
    try {
      await viewerJson("/api/ig/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add",
          url: parsed.url,
          note,
          source: "android",
        }),
      });
      setDone(true);
    } catch {
      setError("Couldn't save that link");
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-8">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-ink-800 p-5">
        <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-accent-soft">Ad Archive</p>
        <h1 className="mt-1 text-xl font-semibold text-white">Save to Instagram swipe file</h1>
        {done ? (
          <div className="mt-4">
            <p className="text-sm text-ink-100">Saved. It will show in the Instagram section.</p>
            <Link
              href="/?tab=file&section=ig"
              className="pressable tap mt-4 inline-flex w-full items-center justify-center rounded-2xl bg-accent text-sm font-semibold text-white"
            >
              Open Instagram section
            </Link>
          </div>
        ) : (
          <div className="mt-4">
            {parsed ? (
              <p className="break-all text-sm text-ink-100">{parsed.url}</p>
            ) : (
              <p className="text-sm text-ink-100">No Instagram link found</p>
            )}
            <label className="mt-3 block text-xs font-medium text-ink-200">
              Note
              <textarea
                value={note}
                maxLength={500}
                rows={3}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Optional"
                className="mt-1 w-full resize-none rounded-2xl border border-white/10 bg-ink-900 px-3 py-2 text-sm text-white outline-none placeholder:text-ink-300 focus:border-accent"
              />
            </label>
            <p className="mt-1 text-right text-[11px] tabular-nums text-ink-300">{note.trim().length}/500</p>
            {error ? <p className="mt-2 text-sm text-rose-300">{error}</p> : null}
            <button
              type="button"
              disabled={!parsed || busy}
              onClick={() => void save()}
              className="pressable tap mt-3 inline-flex w-full items-center justify-center rounded-2xl bg-accent text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? "Saving…" : "Save to Instagram swipe file"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
