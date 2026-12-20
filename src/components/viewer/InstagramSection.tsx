"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AdVideoPlayer } from "@/components/AdVideoPlayer";
import { Toast } from "@/components/Toast";
import { blankIgCard, IG_CTA_TYPES, type IgCard, type IgCardLink, type IgFeed, type IgFilters, type IgSlide } from "@/lib/igFeed";
import { ANGLES, HOOKS, OFFERS } from "@/lib/insightFilters";
import { embedUrl, parseIgUrl, type IgKind } from "@/lib/igUrl";
import { formatDate } from "@/lib/media";
import { viewerJson } from "@/lib/viewerFetch";
import { TagChips, applyTagFilter } from "./InsightBits";

type Patch = Record<string, string | null>;

const FORMATS: { value: string; label: string }[] = [
  { value: "", label: "All" },
  { value: "video", label: "Video" },
  { value: "image", label: "Image" },
  { value: "carousel", label: "Carousel" },
  { value: "ugc", label: "UGC" },
];

const ACCOUNTS: { value: "brand" | "creator"; label: string }[] = [
  { value: "brand", label: "Brand" },
  { value: "creator", label: "Creator" },
];

function filtersActive(filters: IgFilters): boolean {
  return Boolean(
    filters.tokens.length ||
      filters.format ||
      filters.hooks.length ||
      filters.angles.length ||
      filters.offers.length ||
      filters.collection ||
      filters.brands.length ||
      filters.products.length ||
      filters.accounts.length ||
      filters.ctas.length ||
      filters.code
  );
}

function feedQuery(filters: IgFilters): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.format) params.set("format", filters.format);
  if (filters.hooks.length) params.set("hook", filters.hooks.join(","));
  if (filters.angles.length) params.set("angle", filters.angles.join(","));
  if (filters.offers.length) params.set("offer", filters.offers.join(","));
  if (filters.collection) params.set("collection", filters.collection);
  if (filters.brands.length) params.set("brand", filters.brands.join(","));
  if (filters.products.length) params.set("product", filters.products.join(","));
  if (filters.accounts.length) params.set("account", filters.accounts.join(","));
  if (filters.ctas.length) params.set("cta", filters.ctas.join(","));
  if (filters.code) params.set("code", "1");
  return params.toString();
}

function clock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, "0")}`;
}

function compactCount(value: number): string {
  return new Intl.NumberFormat("en-AU", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function downloadHref(card: IgCard): string | null {
  return card.slides[0]?.src || card.poster_url;
}

function kindLabel(kind: IgKind): string {
  if (kind === "reel") return "Reel";
  if (kind === "tv") return "Video";
  return "Post";
}

function hookSourceLabel(source: string | null): string | null {
  if (source === "voice track") return "voice";
  if (source === "on-screen text") return "on-screen";
  if (source === "caption") return "caption";
  return null;
}

function sharedLabel(iso: string | null): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const mins = Math.floor((Date.now() - then) / 60000);
  if (mins < 1) return "Shared just now";
  if (mins < 60) return `Shared ${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Shared ${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `Shared ${days} day${days === 1 ? "" : "s"} ago`;
  try {
    const formatted = new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Melbourne",
      day: "numeric",
      month: "short",
    }).format(new Date(then));
    return `Shared ${formatted}`;
  } catch {
    return `Shared ${iso.slice(0, 10)}`;
  }
}

function placeholder(parsed: NonNullable<ReturnType<typeof parseIgUrl>>, note: string): IgCard {
  return blankIgCard({
    id: parsed.id,
    url: parsed.url,
    kind: parsed.kind,
    embed_url: embedUrl(parsed),
    status: "processing",
    note,
    shared_at: new Date().toISOString(),
    source: "paste",
  });
}

export function InstagramSection({
  active,
  filters,
  onFilters,
  onClear,
  onMeta,
}: {
  active: boolean;
  filters: IgFilters;
  onFilters: (patch: Patch) => void;
  onClear: () => void;
  onMeta: (meta: { total: number; processing: number }) => void;
}) {
  const query = useMemo(() => feedQuery(filters), [filters]);
  const [feed, setFeed] = useState<IgFeed | null>(null);
  const [items, setItems] = useState<IgCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [search, setSearch] = useState(filters.q);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const pending = useRef(0);
  const requestId = useRef(0);
  const onFiltersRef = useRef(onFilters);
  const onMetaRef = useRef(onMeta);
  onFiltersRef.current = onFilters;
  onMetaRef.current = onMeta;
  const shown = items ?? feed?.items ?? [];

  const load = useCallback(async () => {
    const id = ++requestId.current;
    const data = await viewerJson<IgFeed>(`/api/ig/saves${query ? `?${query}` : ""}`);
    if (id !== requestId.current) return data;
    if (pending.current === 0) {
      setFeed(data);
      setItems(null);
      setError(null);
    }
    return data;
  }, [query]);

  useEffect(() => {
    let cancel = false;
    void load().catch(() => {
      if (!cancel) setError("Couldn't load Instagram saves.");
    });
    return () => {
      cancel = true;
    };
  }, [load]);

  useEffect(() => {
    onMetaRef.current({ total: feed?.total ?? 0, processing: feed?.processing ?? 0 });
  }, [feed]);

  useEffect(() => {
    if (!active || (feed?.processing ?? 0) < 1) return;
    let timer = 0;
    const start = () => {
      window.clearInterval(timer);
      if (document.visibilityState === "hidden") return;
      timer = window.setInterval(() => {
        if (document.visibilityState === "hidden" || pending.current > 0) return;
        void load().catch(() => {});
      }, 60_000);
    };
    const onVis = () => {
      if (document.visibilityState === "hidden") window.clearInterval(timer);
      else start();
    };
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [active, feed?.processing, load]);

  useEffect(() => {
    setSearch(filters.q);
  }, [filters.q]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const next = search.trim();
      if (next === filters.q.trim()) return;
      onFiltersRef.current({ q: next || null });
    }, 250);
    return () => window.clearTimeout(handle);
  }, [filters.q, search]);

  useEffect(() => {
    if (!confirmId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmId]);

  async function addLink() {
    const raw = text;
    const parsed = parseIgUrl(raw);
    if (!parsed) {
      setToast("No Instagram post or reel link found.");
      return;
    }
    const noteTrim = note.trim();
    const previous = shown;
    const existing = previous.find((item) => item.id === parsed.id);
    const card = placeholder(parsed, noteTrim || existing?.note || "");
    if (existing) card.shared_at = existing.shared_at;
    const optimistic = existing
      ? previous.map((item) => (item.id === parsed.id ? { ...item, note: card.note } : item))
      : [card, ...previous];
    pending.current += 1;
    setItems(optimistic);
    setBusy(true);
    try {
      await viewerJson("/api/ig/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add", text: raw, note: noteTrim, source: "paste" }),
      });
      setText("");
      setNote("");
      setNoteOpen(false);
      pending.current -= 1;
      try {
        await load();
      } catch {
        setToast("Saved. The list will refresh in a moment.");
      }
    } catch {
      pending.current = Math.max(0, pending.current - 1);
      setItems(previous);
      setToast("Couldn't save that link");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    const previous = shown;
    pending.current += 1;
    setItems(previous.filter((item) => item.id !== id));
    setConfirmId(null);
    try {
      await viewerJson("/api/ig/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", id }),
      });
      pending.current -= 1;
      await load();
    } catch {
      pending.current = Math.max(0, pending.current - 1);
      setItems(previous);
      setToast("Couldn't remove that save");
    }
  }

  async function saveNote(card: IgCard, next: string) {
    const previous = shown;
    const trimmed = next.trim();
    pending.current += 1;
    setItems(previous.map((item) => (item.id === card.id ? { ...item, note: trimmed } : item)));
    try {
      await viewerJson("/api/ig/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "note", id: card.id, note: trimmed, url: card.url }),
      });
      pending.current -= 1;
      await load();
    } catch {
      pending.current = Math.max(0, pending.current - 1);
      setItems(previous);
      setToast("Couldn't save the note");
      throw new Error("note");
    }
  }

  function toggle(field: string, value: string, current: string[]) {
    const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
    onFilters({ [field]: next.length ? next.join(",") : null });
  }

  const filtering = filtersActive(filters);
  const activeCount =
    (filters.tokens.length ? 1 : 0) +
    (filters.format ? 1 : 0) +
    (filters.hooks.length ? 1 : 0) +
    (filters.angles.length ? 1 : 0) +
    (filters.offers.length ? 1 : 0) +
    (filters.collection ? 1 : 0) +
    (filters.brands.length ? 1 : 0) +
    (filters.products.length ? 1 : 0) +
    (filters.accounts.length ? 1 : 0) +
    (filters.ctas.length ? 1 : 0) +
    (filters.code ? 1 : 0);
  const brandFacets = (feed?.facets.brand ?? []).filter(
    (item) => item.key === "none" || item.count > 0 || filters.brands.includes(item.key)
  );
  const brandLabels = Object.fromEntries(brandFacets.map((item) => [item.key, item.label]));
  const brandCounts = Object.fromEntries(brandFacets.map((item) => [item.key, item.count]));
  const productLabels = Object.fromEntries((feed?.facets.product ?? []).map((item) => [item.key, item.label]));
  const ctaValues = IG_CTA_TYPES.filter((value) => (feed?.facets.cta[value] ?? 0) > 0 || filters.ctas.includes(value));

  return (
    <div>
      <form
        className="mb-3 rounded-2xl border border-white/10 bg-ink-800 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          void addLink();
        }}
      >
        <label className="block text-sm font-semibold text-white">
          Add an Instagram link
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Paste a link or the share text"
            className="mt-2 h-11 w-full rounded-xl border border-white/10 bg-ink-900 px-3 text-sm font-normal text-white outline-none placeholder:text-ink-300 focus:border-accent"
          />
        </label>
        <button
          type="button"
          className="mt-2 text-xs font-semibold text-accent-soft md:hidden"
          aria-expanded={noteOpen}
          onClick={() => setNoteOpen((open) => !open)}
        >
          {noteOpen ? "Hide note" : "Add a note"}
        </button>
        <label className={`mt-2 text-xs font-medium text-ink-200 ${noteOpen ? "block" : "hidden"} md:block`}>
          Note
          <textarea
            value={note}
            maxLength={500}
            rows={2}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Optional"
            className="mt-1 w-full resize-none rounded-xl border border-white/10 bg-ink-900 px-3 py-2 text-sm font-normal text-white outline-none placeholder:text-ink-300 focus:border-accent"
          />
        </label>
        <div className="mt-2 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <span className={`text-[11px] tabular-nums text-ink-300 ${noteOpen ? "block" : "hidden"} md:block`}>
            {note.trim().length}/500
          </span>
          <button
            type="submit"
            disabled={busy || !text.trim()}
            className="pressable tap inline-flex h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50 md:w-auto md:px-4"
          >
            {busy ? "Adding…" : "Add"}
          </button>
        </div>
        <p className="mt-2 text-xs text-ink-300">Tip: share straight from Instagram with the iPhone Shortcut</p>
      </form>

      <div className="mb-3">
        <div className="flex items-center gap-2">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search Instagram saves</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search brand, product, caption, on-screen text, code…"
              className="h-11 w-full rounded-full border border-white/10 bg-ink-800 px-4 text-sm text-white outline-none placeholder:text-ink-300 focus:border-accent"
            />
          </label>
          <button
            type="button"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
            className="pressable tap inline-flex h-11 shrink-0 items-center justify-center rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-white md:hidden"
          >
            Filters{activeCount ? ` (${activeCount})` : ""}
          </button>
          <p className="hidden shrink-0 text-sm font-semibold tabular-nums text-ink-100 md:block">
            {feed ? (feed.total === 1 ? "1 save" : `${feed.total} saves`) : ""}
          </p>
        </div>
        <p className="mt-1 text-xs font-medium tabular-nums text-ink-300 md:hidden">
          {feed ? (feed.total === 1 ? "1 save" : `${feed.total} saves`) : ""}
        </p>
        <div className={`${filtersOpen ? "mt-2 block" : "hidden"} md:mt-2 md:block`}>
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="Format"
              value={filters.format ?? ""}
              onChange={(event) => onFilters({ format: event.target.value || null })}
              className="h-11 rounded-full border border-white/10 bg-ink-800 px-3 text-sm text-white"
            >
              {FORMATS.map((option) => (
                <option key={option.label} value={option.value}>
                  {option.label}
                  {option.value && feed ? ` (${feed.facets.format[option.value as "image"] ?? 0})` : ""}
                </option>
              ))}
            </select>
            {feed && feed.collections.length > 0 ? (
              <select
                aria-label="Collection"
                value={filters.collection ?? ""}
                onChange={(event) => onFilters({ collection: event.target.value || null })}
                className="h-11 rounded-full border border-white/10 bg-ink-800 px-3 text-sm text-white"
              >
                <option value="">All collections</option>
                {feed.collections.map((name) => (
                  <option key={name} value={name}>
                    {name}
                    {feed.facets.collection[name] != null ? ` (${feed.facets.collection[name]})` : ""}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          {brandFacets.length > 0 ? (
            <ChipRow
              label="Brand"
              values={brandFacets.map((item) => item.key)}
              labels={brandLabels}
              selected={filters.brands}
              counts={brandCounts}
              onToggle={(value) => toggle("brand", value, filters.brands)}
            />
          ) : null}
          <ChipRow
            label="Account"
            values={ACCOUNTS.map((item) => item.value)}
            labels={{ brand: "Brand", creator: "Creator" }}
            selected={filters.accounts}
            counts={feed ? { brand: feed.facets.account.brand, creator: feed.facets.account.creator } : undefined}
            onToggle={(value) => toggle("account", value, filters.accounts)}
          />
          <div className="mt-2">
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-300">Code</p>
            <button
              type="button"
              aria-pressed={filters.code}
              onClick={() => onFilters({ code: filters.code ? null : "1" })}
              className={`pressable tap rounded-full px-2.5 text-xs font-semibold ${filters.code ? "bg-accent text-white" : "bg-white/10 text-ink-100"}`}
            >
              Has code{feed ? ` ${feed.facets.code}` : ""}
            </button>
          </div>
          {ctaValues.length > 0 ? (
            <ChipRow
              label="CTA"
              values={ctaValues}
              selected={filters.ctas}
              counts={feed?.facets.cta}
              onToggle={(value) => toggle("cta", value, filters.ctas)}
            />
          ) : null}
          <ChipRow label="Hook" values={HOOKS} selected={filters.hooks} counts={feed?.facets.hook} onToggle={(value) => toggle("hook", value, filters.hooks)} />
          <ChipRow label="Angle" values={ANGLES} selected={filters.angles} counts={feed?.facets.angle} onToggle={(value) => toggle("angle", value, filters.angles)} />
          <ChipRow label="Offer" values={OFFERS} selected={filters.offers} counts={feed?.facets.offer} onToggle={(value) => toggle("offer", value, filters.offers)} />
        </div>
        {activeCount > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {filters.q ? <Dismiss label={filters.q} onClick={() => onFilters({ q: null })} /> : null}
            {filters.format ? <Dismiss label={FORMATS.find((item) => item.value === filters.format)?.label ?? filters.format} onClick={() => onFilters({ format: null })} /> : null}
            {filters.collection ? <Dismiss label={filters.collection} onClick={() => onFilters({ collection: null })} /> : null}
            {filters.brands.map((value) => (
              <Dismiss key={value} label={brandLabels[value] ?? (value === "none" ? "No brand detected" : value)} onClick={() => toggle("brand", value, filters.brands)} />
            ))}
            {filters.products.map((value) => (
              <Dismiss key={value} label={productLabels[value] ?? value} onClick={() => toggle("product", value, filters.products)} />
            ))}
            {filters.accounts.map((value) => (
              <Dismiss key={value} label={value === "brand" ? "Brand" : "Creator"} onClick={() => toggle("account", value, filters.accounts)} />
            ))}
            {filters.code ? <Dismiss label="Has code" onClick={() => onFilters({ code: null })} /> : null}
            {filters.ctas.map((value) => (
              <Dismiss key={value} label={value} onClick={() => toggle("cta", value, filters.ctas)} />
            ))}
            {filters.hooks.map((value) => (
              <Dismiss key={value} label={value} onClick={() => toggle("hook", value, filters.hooks)} />
            ))}
            {filters.angles.map((value) => (
              <Dismiss key={value} label={value} onClick={() => toggle("angle", value, filters.angles)} />
            ))}
            {filters.offers.map((value) => (
              <Dismiss key={value} label={value} onClick={() => toggle("offer", value, filters.offers)} />
            ))}
            <button type="button" onClick={onClear} className="pressable tap rounded-full px-2 text-xs font-semibold text-accent-soft">
              Clear all
            </button>
          </div>
        ) : null}
      </div>

      {error ? <p className="mb-3 text-sm text-rose-300">{error}</p> : null}
      {!feed && !error ? <p className="text-sm text-ink-300">Loading…</p> : null}
      {feed && shown.length === 0 ? (
        filtering ? (
          <div className="rounded-2xl border border-dashed border-white/15 px-5 py-12 text-center">
            <p className="text-lg font-semibold text-white">No saves match</p>
            <button type="button" onClick={onClear} className="pressable tap mt-4 inline-flex items-center justify-center rounded-2xl bg-accent px-4 text-sm font-semibold text-white">
              Clear filters
            </button>
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-white/15 px-5 py-12 text-center">
            <p className="text-lg font-semibold text-white">No Instagram saves yet</p>
            <p className="mt-2 text-sm text-ink-200">Paste a post or reel link above, or share one from the Instagram app. It shows up here while it processes, then as a full copy after the next run on the archive box.</p>
            <p className="mt-3 text-sm text-ink-100">Set up the iPhone Shortcut: in the Shortcuts app, add a share-sheet shortcut that sends the Instagram link to this viewer. The share token stays on the server.</p>
          </div>
        )
      ) : (
        <ul className="grid grid-cols-1 gap-3 min-[520px]:grid-cols-2 min-[1024px]:grid-cols-3 min-[1440px]:grid-cols-4">
          {shown.map((card) => (
            <IgCardView
              key={card.id}
              card={card}
              onRemove={() => setConfirmId(card.id)}
              onNote={(next) => saveNote(card, next)}
              onPatch={onFilters}
              onProduct={(name) => toggle("product", name.toLowerCase(), filters.products)}
              onCta={(value) => toggle("cta", value, filters.ctas)}
              onToast={setToast}
            />
          ))}
        </ul>
      )}

      {confirmId ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center">
          <button type="button" className="absolute inset-0 bg-black/60" aria-label="Close" onClick={() => setConfirmId(null)} />
          <div
            role="dialog"
            aria-label="Remove save"
            className="relative w-full rounded-t-3xl bg-ink-800 p-4 md:max-w-md md:rounded-3xl"
            style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
          >
            <p className="text-base font-semibold text-white">Remove this save?</p>
            <p className="mt-1 text-sm text-ink-200">It leaves the Instagram section. Sharing it again brings it back.</p>
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={() => void remove(confirmId)} className="pressable tap inline-flex flex-1 items-center justify-center rounded-2xl bg-rose-500 text-sm font-semibold text-white">
                Remove
              </button>
              <button type="button" onClick={() => setConfirmId(null)} className="pressable tap inline-flex flex-1 items-center justify-center rounded-2xl border border-white/10 bg-ink-700 text-sm font-semibold text-white">
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}
      <Toast message={toast} onDone={() => setToast(null)} />
    </div>
  );
}

export function IgCardView({
  card,
  onRemove,
  onNote,
  onPatch,
  onProduct,
  onCta,
  onToast,
}: {
  card: IgCard;
  onRemove: () => void;
  onNote: (note: string) => Promise<void>;
  onPatch: (patch: Patch) => void;
  onProduct: (name: string) => void;
  onCta: (type: string) => void;
  onToast: (message: string) => void;
}) {
  const [preview, setPreview] = useState(false);
  const [editing, setEditing] = useState(false);
  const download = card.status === "ready" ? downloadHref(card) : null;
  const failed = card.status === "unavailable" || card.status === "failed";
  return (
    <li className="flex min-w-0 flex-col overflow-hidden break-words rounded-2xl border border-white/10 bg-ink-800">
      {card.status === "processing" ? <PendingTile card={card} /> : null}
      {card.status === "ready" ? <ReadyMedia card={card} /> : null}
      <div className="flex flex-1 flex-col gap-2 p-2">
        {card.status === "processing" ? (
          <p className="inline-flex items-center gap-1.5 rounded-full bg-accent/20 px-2 py-1 text-[11px] font-semibold leading-snug text-accent-soft">
            <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
              <span className="absolute inline-flex h-full w-full rounded-full bg-accent opacity-75 motion-safe:animate-ping" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
            </span>
            Processing — full copy after the next box run
          </p>
        ) : null}
        {card.status === "processing" && card.embed_url ? (
          <button
            type="button"
            onClick={() => setPreview(true)}
            className="pressable inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-white/10 bg-ink-700 text-sm font-semibold text-white"
          >
            Preview
          </button>
        ) : null}
        {failed ? (
          <p className="rounded-full bg-white/10 px-2 py-1 text-[11px] font-semibold leading-snug text-ink-200">
            {"Couldn't copy this post (private, removed or embedding blocked?)"}
          </p>
        ) : null}
        <Identity card={card} />
        <Badges card={card} onPatch={onPatch} />
        <Extracted card={card} onProduct={onProduct} onCta={onCta} onToast={onToast} />
        {card.caption ? <Caption text={card.caption} /> : null}
        <NoteEditor note={card.note} editing={editing} onEditing={setEditing} onSave={onNote} />
        <OnScreen card={card} />
        <TagChips
          tags={
            card.tags
              ? {
                  hook: card.tags.hook,
                  angles: card.tags.angles,
                  offer: card.tags.offer,
                  format: card.tags.format === "image" || card.tags.format === "video" ? card.tags.format : null,
                  production: card.tags.production === "ugc" || card.tags.production === "produced" ? card.tags.production : null,
                }
              : null
          }
          onPick={(field, value) => onPatch(applyTagFilter(field, value))}
        />
        <IgTranscript card={card} />
        <ControlRow card={card} download={download} onRemove={onRemove} onEditNote={() => setEditing(true)} />
      </div>
      {preview && card.embed_url ? <EmbedPreview url={card.embed_url} onClose={() => setPreview(false)} /> : null}
    </li>
  );
}

function Identity({ card }: { card: IgCard }) {
  const meta = [
    card.posted_at ? formatDate(card.posted_at) : null,
    typeLabel(card),
    card.views != null ? `${compactCount(card.views)} views` : null,
    card.likes != null ? `${compactCount(card.likes)} likes` : null,
  ].filter(Boolean);
  if (!card.owner_username && !card.owner_full_name && meta.length === 0) return null;
  return (
    <div className="min-w-0">
      {card.owner_username ? (
        <a
          href={`https://www.instagram.com/${encodeURIComponent(card.owner_username)}/`}
          target="_blank"
          rel="noopener noreferrer"
          className="block break-words text-sm font-semibold text-white [overflow-wrap:anywhere]"
        >
          @{card.owner_username}
        </a>
      ) : null}
      {card.owner_full_name ? <p className="break-words text-xs text-ink-300">{card.owner_full_name}</p> : null}
      {meta.length ? <p className="mt-0.5 break-words text-xs text-ink-300">{meta.join(" · ")}</p> : null}
    </div>
  );
}

function Badges({ card, onPatch }: { card: IgCard; onPatch: (patch: Patch) => void }) {
  const account = card.account_type === "brand" ? "Brand account" : card.account_type === "creator" ? "Creator" : null;
  if (!card.paid_partnership && !card.collection && !account && card.ad_disclosure.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {card.paid_partnership ? (
        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-ink-100">Paid partnership</span>
      ) : null}
      {account ? (
        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-ink-100">{account}</span>
      ) : null}
      {card.ad_disclosure.map((tag) => (
        <span key={tag} className="rounded-full bg-white/5 px-2 py-0.5 text-[11px] font-medium text-ink-300">
          {tag}
        </span>
      ))}
      {card.collection ? (
        <button type="button" onClick={() => onPatch({ collection: card.collection })} className="pressable tap rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-ink-100">
          {card.collection}
        </button>
      ) : null}
    </div>
  );
}

function Extracted({
  card,
  onProduct,
  onCta,
  onToast,
}: {
  card: IgCard;
  onProduct: (name: string) => void;
  onCta: (type: string) => void;
  onToast: (message: string) => void;
}) {
  const [why, setWhy] = useState(false);
  const [moreProducts, setMoreProducts] = useState(false);
  const brand = card.brand;
  const products = moreProducts ? card.products : card.products.slice(0, 3);
  const extra = card.products.length - 3;
  const offer = card.offer_text[0];
  const hook = card.creative?.hook_text?.trim() || null;
  const hookSource = hookSourceLabel(card.creative?.hook_source ?? null);
  const formats = card.creative?.format ?? [];
  const showWhy = Boolean(brand && (brand.evidence.length > 0 || card.brand_candidates.length > 0));
  if (!brand && products.length === 0 && card.discount_codes.length === 0 && !offer && !hook && formats.length === 0 && card.cta.length === 0 && card.links.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-1.5">
      {brand ? (
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-white">
            <span className="font-semibold">{brand.name}</span>
            {brand.handle ? (
              <a
                href={`https://www.instagram.com/${encodeURIComponent(brand.handle)}/`}
                target="_blank"
                rel="noopener noreferrer"
                className="break-words text-xs font-medium text-ink-300 [overflow-wrap:anywhere]"
              >
                @{brand.handle}
              </a>
            ) : null}
            {brand.confidence === "high" ? (
              <span aria-label="High confidence" title="High confidence" className="inline-block h-2 w-2 rounded-full bg-accent" />
            ) : brand.confidence === "medium" ? (
              <span aria-label="Medium confidence" title="Medium confidence" className="inline-block h-2 w-2 rounded-full border border-accent" />
            ) : null}
            {showWhy ? (
              <button type="button" aria-expanded={why} onClick={() => setWhy((open) => !open)} className="text-[11px] font-semibold text-accent-soft">
                Why?
              </button>
            ) : null}
          </p>
          {why ? (
            <div className="mt-1">
              {brand.evidence.length > 0 ? (
                <ul className="list-disc space-y-0.5 pl-4 text-xs text-ink-200">
                  {brand.evidence.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
              {card.brand_candidates.length > 0 ? (
                <p className="mt-1 break-words text-xs text-ink-300">
                  Also seen:{" "}
                  {card.brand_candidates.map((item) => `${item.name}${item.handle ? ` @${item.handle}` : ""}`).join(", ")}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {card.products.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {products.map((product) => (
            <button
              key={product.name}
              type="button"
              onClick={() => onProduct(product.name)}
              className="pressable tap rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-ink-100"
            >
              {product.name}
            </button>
          ))}
          {!moreProducts && extra > 0 ? (
            <button type="button" onClick={() => setMoreProducts(true)} className="rounded-full px-2 py-0.5 text-[11px] font-semibold text-accent-soft">
              +{extra} more
            </button>
          ) : null}
        </div>
      ) : null}
      {card.discount_codes.length > 0 || offer ? (
        <div className="min-w-0">
          {card.discount_codes.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {card.discount_codes.slice(0, 3).map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(code).then(
                      () => onToast(`Copied ${code}`),
                      () => onToast("Couldn't copy the code")
                    );
                  }}
                  className="pressable tap rounded-full bg-accent/20 px-2 py-0.5 text-[11px] font-semibold text-accent-soft"
                >
                  Code: {code}
                </button>
              ))}
            </div>
          ) : null}
          {offer ? <p className="mt-1 line-clamp-2 break-words text-xs text-ink-300">{offer.text}</p> : null}
        </div>
      ) : null}
      {hook ? (
        <p className="line-clamp-2 break-words text-xs text-ink-300">
          Hook: {hook}
          {hookSource ? <span className="text-ink-400"> · {hookSource}</span> : null}
        </p>
      ) : null}
      {formats.length > 0 || card.cta.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {formats.map((format) => (
            <span key={format} className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-ink-100">
              {format}
            </span>
          ))}
          {card.cta.map((item) => (
            <button
              key={`${item.type}-${item.text}`}
              type="button"
              onClick={() => onCta(item.type)}
              className="pressable tap rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-ink-100"
            >
              {item.type}
            </button>
          ))}
        </div>
      ) : null}
      {card.links.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {card.links.map((link) => (
            <LinkChip key={link.href} link={link} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function LinkChip({ link }: { link: IgCardLink }) {
  return (
    <a
      href={link.href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="pressable tap max-w-full truncate rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-ink-100"
    >
      {link.host}
    </a>
  );
}

function OnScreen({ card }: { card: IgCard }) {
  const [open, setOpen] = useState(false);
  if (card.on_screen_text.length === 0) return null;
  const frames = card.ocr?.frames;
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="text-xs font-semibold text-accent-soft">
        {open ? "Hide on-screen text" : "On-screen text"}
      </button>
      {open ? (
        <div className="mt-1 max-h-32 overflow-y-auto rounded-xl bg-black/30 px-2 py-1.5">
          {frames != null ? <p className="mb-1 text-[11px] text-ink-300">{frames} frames read</p> : null}
          <ul className="space-y-0.5 text-sm leading-relaxed text-ink-50">
            {card.on_screen_text.map((line, index) => (
              <li key={`${index}-${line}`} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function PendingTile({ card }: { card: IgCard }) {
  const shared = sharedLabel(card.shared_at);
  return (
    <div className="relative h-40 overflow-hidden bg-ink-900">
      {card.poster_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={card.poster_url} alt="" className="absolute inset-0 h-full w-full object-cover" />
      ) : null}
      <div className={`relative flex h-full items-center gap-3 px-3 ${card.poster_url ? "bg-black/50" : ""}`}>
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/10 text-white">
          <InstagramGlyph />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">{kindLabel(card.kind)}</p>
          <p className="truncate font-mono text-xs text-ink-300">{card.id}</p>
          {shared ? <p className="text-xs text-ink-200">{shared}</p> : null}
        </div>
      </div>
    </div>
  );
}

function EmbedPreview({ url, onClose }: { url: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center overflow-auto sm:items-center">
      <button type="button" className="absolute inset-0 bg-black/70" aria-label="Close preview" onClick={onClose} />
      <div
        role="dialog"
        aria-label="Instagram preview"
        className="relative mb-0 flex max-h-[80vh] flex-col overflow-hidden rounded-t-3xl bg-ink-800 sm:rounded-3xl"
        style={{ width: "min(540px, max(326px, calc(100vw - 32px)))" }}
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <p className="text-sm font-semibold text-white">Preview</p>
          <button type="button" onClick={onClose} className="pressable tap rounded-xl px-3 text-sm font-semibold text-white">
            Close
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto" style={{ height: "min(640px, 80vh)" }}>
          <iframe
            src={url}
            title="Instagram preview"
            sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            className="h-[640px] w-full min-w-[326px]"
          />
        </div>
      </div>
    </div>
  );
}

function typeLabel(card: IgCard): string | null {
  if (card.type === "video") return card.video_duration ? `Video ${clock(card.video_duration)}` : "Video";
  if (card.type === "image") return "Image";
  if (card.type === "carousel") return "Carousel";
  return null;
}

function ReadyMedia({ card }: { card: IgCard }) {
  if (card.slides.length > 1) return <Carousel slides={card.slides} />;
  const slide = card.slides[0];
  if (slide?.type === "video") {
    return (
      <AdVideoPlayer
        sources={[slide.src]}
        poster={slide.poster ?? card.poster_url}
        pageName={card.owner_username ? `@${card.owner_username}` : "Instagram"}
      />
    );
  }
  const image = slide?.type === "image" ? slide.src : card.poster_url;
  if (image) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={image} alt="" loading="lazy" className="aspect-[4/5] w-full object-cover" />
    );
  }
  return (
    <div className="flex h-40 items-center justify-center bg-black px-3 text-center text-sm text-ink-200">
      Media isn&apos;t available
    </div>
  );
}

function Carousel({ slides }: { slides: IgSlide[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  return (
    <div>
      <div
        ref={ref}
        className="flex snap-x snap-mandatory overflow-x-auto"
        onScroll={(event) => {
          const el = event.currentTarget;
          if (!el.clientWidth) return;
          setIndex(Math.round(el.scrollLeft / el.clientWidth));
        }}
      >
        {slides.map((slide, i) => (
          <div key={`${slide.src}-${i}`} className="w-full shrink-0 snap-center">
            {slide.type === "video" ? (
              <video
                src={slide.src}
                poster={slide.poster}
                controls
                playsInline
                muted
                preload="metadata"
                className="aspect-[4/5] w-full bg-black object-contain"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={slide.src} alt="" loading="lazy" className="aspect-[4/5] w-full object-cover" />
            )}
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-center gap-1.5">
        {slides.map((slide, i) => (
          <button
            key={`${slide.src}-dot-${i}`}
            type="button"
            aria-label={`Slide ${i + 1}`}
            aria-current={i === index}
            onClick={() => {
              const el = ref.current;
              if (!el) return;
              el.scrollTo({ left: i * el.clientWidth, behavior: "smooth" });
            }}
            className={`h-1.5 w-1.5 rounded-full ${i === index ? "bg-white" : "bg-white/30"}`}
          />
        ))}
      </div>
    </div>
  );
}

function Caption({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    setOverflow(el.scrollHeight > el.clientHeight + 1);
  }, [open, text]);
  return (
    <div>
      <p ref={ref} className={open ? "whitespace-pre-wrap break-words text-sm text-ink-100" : "line-clamp-3 whitespace-pre-wrap break-words text-sm text-ink-100"}>
        {text}
      </p>
      {open || overflow ? (
        <button type="button" onClick={() => setOpen((value) => !value)} className="text-xs font-semibold text-accent-soft">
          {open ? "less" : "more"}
        </button>
      ) : null}
    </div>
  );
}

function NoteEditor({
  note,
  editing,
  onEditing,
  onSave,
}: {
  note: string;
  editing: boolean;
  onEditing: (editing: boolean) => void;
  onSave: (note: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(note);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setDraft(note);
  }, [note]);
  if (!editing && !note) return null;
  return (
    <div>
      {editing ? (
        <div>
          <textarea
            value={draft}
            maxLength={500}
            rows={3}
            onChange={(event) => setDraft(event.target.value)}
            className="w-full resize-none rounded-xl border border-white/10 bg-ink-900 px-2 py-1.5 text-sm text-white outline-none focus:border-accent"
          />
          <p className="mt-1 text-[11px] tabular-nums text-ink-300">{draft.trim().length}/500</p>
          <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => {
                setDraft(note);
                onEditing(false);
              }}
              className="pressable inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-white/10 bg-ink-700 text-sm font-semibold text-white"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onSave(draft)
                  .then(() => onEditing(false))
                  .catch(() => {})
                  .finally(() => setBusy(false));
              }}
              className="pressable inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-white disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </div>
      ) : (
        <p className="whitespace-pre-wrap break-words text-sm text-ink-50">{note}</p>
      )}
    </div>
  );
}

function ControlRow({
  card,
  download,
  onRemove,
  onEditNote,
}: {
  card: IgCard;
  download: string | null;
  onRemove: () => void;
  onEditNote: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const label = card.note ? "Edit note" : "Note";
  const button = "pressable inline-flex h-11 min-h-11 min-w-0 flex-1 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-xl px-1.5 text-[11px] font-semibold";
  return (
    <div className={`relative mt-auto grid gap-2 ${download ? "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_2.75rem] min-[1024px]:grid-cols-4" : "grid-cols-3"}`}>
      <button type="button" onClick={onEditNote} className={`${button} border border-white/10 bg-ink-700 text-white`}>
        <NoteIcon />
        {label}
      </button>
      {card.url ? (
        <a href={card.url} target="_blank" rel="noopener noreferrer" aria-label="Open on Instagram" className={`${button} border border-white/10 bg-ink-700 text-white`}>
          <OpenIcon />
          Open
        </a>
      ) : (
        <button type="button" disabled className={`${button} border border-white/10 bg-ink-700 text-white opacity-50`}>
          Open
        </button>
      )}
      <button type="button" onClick={onRemove} className={`${button} bg-rose-500/20 text-rose-100`}>
        <RemoveIcon />
        Remove
      </button>
      {download ? (
        <a href={download} download rel="noopener" className={`${button} max-[1023px]:hidden border border-white/10 bg-ink-700 text-white`}>
          <DownloadIcon />
          Download
        </a>
      ) : null}
      {download ? (
        <div className="relative min-[1024px]:hidden">
          <button
            type="button"
            aria-label="More"
            aria-expanded={menu}
            onClick={() => setMenu((open) => !open)}
            className="pressable inline-flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-ink-700 text-sm font-semibold text-white"
          >
            …
          </button>
          {menu ? (
            <div className="absolute bottom-12 right-0 z-20 min-w-[9rem] rounded-xl border border-white/10 bg-ink-700 p-1 shadow-lg">
              <a
                href={download}
                download
                rel="noopener"
                onClick={() => setMenu(false)}
                className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-white"
              >
                <DownloadIcon />
                Download
              </a>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function IgTranscript({ card }: { card: IgCard }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (card.type === "image") return null;
  if (card.transcript_empty) return <p className="text-xs text-ink-300">No speech (music only)</p>;
  if (!card.has_transcript) return null;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (!next || text || error) return;
          void viewerJson<{ transcript: string }>(`/api/ig/transcript?id=${encodeURIComponent(card.id)}`)
            .then((data) => setText(data.transcript))
            .catch(() => setError("Couldn't load the transcript."));
        }}
        className="text-xs font-semibold text-accent-soft"
      >
        {open ? "Hide transcript" : "Transcript"}
      </button>
      {open ? (
        <div className="mt-1 max-h-32 overflow-y-auto rounded-xl bg-black/30 px-2 py-1.5 text-sm leading-relaxed text-ink-50">
          {error ? error : text == null ? "Loading…" : text}
        </div>
      ) : null}
    </div>
  );
}

function ChipRow({
  label,
  values,
  selected,
  counts,
  labels,
  onToggle,
}: {
  label: string;
  values: readonly string[];
  selected: string[];
  counts?: Record<string, number>;
  labels?: Record<string, string>;
  onToggle: (value: string) => void;
}) {
  return (
    <div className="mt-2">
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-300">{label}</p>
      <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
        {values.map((value) => {
          const on = selected.includes(value);
          const count = counts?.[value];
          return (
            <button
              key={value}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(value)}
              className={`pressable tap rounded-full px-2.5 text-xs font-semibold ${on ? "bg-accent text-white" : "bg-white/10 text-ink-100"}`}
            >
              {labels?.[value] ?? value}
              {count != null ? ` ${count}` : ""}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Dismiss({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="pressable tap inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 text-xs font-semibold text-white">
      <span className="max-w-[10rem] truncate">{label}</span>
      <span aria-hidden>×</span>
      <span className="sr-only">Remove {label}</span>
    </button>
  );
}

function InstagramGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="h-7 w-7" aria-hidden>
      <rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="17.2" cy="6.8" r="1" fill="currentColor" />
    </svg>
  );
}

function NoteIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" aria-hidden>
      <path d="M3 2.5h7.2L13 5.3V13.5H3V2.5Z" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M6 8h4M6 10.5h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function OpenIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" aria-hidden>
      <path d="M6 3.5H3.5V12.5H12.5V10" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8.5 3.5H12.5V7.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M7 9 12.5 3.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function RemoveIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" aria-hidden>
      <path d="M3.5 4.5h9M6 4.5V3h4v1.5M5 4.5l.5 8h5l.5-8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" aria-hidden>
      <path d="M8 2.5v7M5.5 7 8 9.5 10.5 7M3.5 12.5h9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
