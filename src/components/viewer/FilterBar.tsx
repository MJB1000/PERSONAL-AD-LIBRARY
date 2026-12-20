"use client";

import { useEffect, useRef, useState } from "react";
import {
  ANGLES,
  HOOKS,
  OFFERS,
  activeFilterCount,
  melbourneToday,
  shiftYmd,
  type FormatFilter,
  type InsightFacets,
  type InsightQuery,
} from "@/lib/insightFilters";
import { viewerJson } from "@/lib/viewerFetch";

type BrandRow = { slug: string; name: string; count: number };

const FORMATS: { value: "" | FormatFilter; label: string }[] = [
  { value: "", label: "All" },
  { value: "image", label: "Image" },
  { value: "video", label: "Video" },
  { value: "ugc", label: "UGC video" },
  { value: "produced", label: "Produced" },
];

type Patch = Record<string, string | null>;

/** Vote screen remembers whether the extra filters are open. */
const VOTE_FILTERS_OPEN_KEY = "ad-archive-vote-filters-open";

const fieldClass =
  "rounded-full border border-white/10 bg-ink-800 text-sm text-white outline-none focus:border-accent";

export function FilterBar({
  filters,
  count,
  facets,
  onChange,
  onClear,
  variant = "default",
}: {
  filters: InsightQuery;
  count: number | null;
  facets?: InsightFacets | null;
  onChange: (patch: Patch) => void;
  onClear: () => void;
  variant?: "default" | "vote";
}) {
  const vote = variant === "vote";
  const [text, setText] = useState(filters.q);
  const [open, setOpen] = useState(false);
  const [brands, setBrands] = useState<BrandRow[]>([]);
  const active = activeFilterCount(filters);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!vote) return;
    try {
      if (localStorage.getItem(VOTE_FILTERS_OPEN_KEY) === "1") setOpen(true);
    } catch {
      /* private mode */
    }
  }, [vote]);

  useEffect(() => {
    setText(filters.q);
  }, [filters.q]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const next = text.trim();
      if (next === filters.q.trim()) return;
      onChangeRef.current({ q: next || null });
    }, 250);
    return () => window.clearTimeout(handle);
  }, [filters.q, text]);

  useEffect(() => {
    let cancel = false;
    void viewerJson<{ brands?: BrandRow[] }>("/api/ads/brands")
      .then((data) => {
        if (cancel) return;
        setBrands((data.brands ?? []).filter((brand) => brand.count > 0));
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, []);

  function toggle(field: "hook" | "angle" | "offer", value: string, current: string[]) {
    const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
    onChange({ [field]: next.length ? next.join(",") : null });
  }

  function applyRange(days: number | null) {
    if (days == null) {
      onChange({ from: null, to: null });
      return;
    }
    const today = melbourneToday();
    onChange({ from: shiftYmd(today, -days), to: today });
  }

  function togglePanel() {
    const next = !open;
    setOpen(next);
    if (!vote) return;
    try {
      localStorage.setItem(VOTE_FILTERS_OPEN_KEY, next ? "1" : "0");
    } catch {
      /* private mode */
    }
  }

  const today = melbourneToday();
  const range =
    filters.from === shiftYmd(today, -7) && filters.to === today
      ? "7d"
      : filters.from === shiftYmd(today, -30) && filters.to === today
        ? "30d"
        : !filters.from && !filters.to
          ? "all"
          : null;

  const brandName = brands.find((brand) => brand.slug === filters.brand)?.name ?? filters.brand;

  const countLabel = count == null ? "" : count === 1 ? "1 ad" : `${count} ads`;
  const panelClass = vote
    ? open
      ? "mt-2 block"
      : "hidden"
    : `${open ? "mt-2 block" : "hidden"} max-h-[45vh] overflow-y-auto md:mt-2 md:block md:max-h-none`;

  return (
    <div className={vote ? "pb-1" : "pb-2"}>
      {vote ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <SearchField text={text} onText={setText} compact />
          <BrandField filters={filters} brands={brands} facets={facets} onChange={onChange} className={`h-9 w-[9.5rem] max-w-[46%] shrink-0 px-3 ${fieldClass}`} />
          <RangePills range={range} onPick={applyRange} compact />
          <button
            type="button"
            aria-expanded={open}
            aria-controls="vote-filters"
            onClick={togglePanel}
            className={`pressable inline-flex h-9 shrink-0 items-center justify-center rounded-full border px-3 text-xs font-semibold ${open ? "border-white bg-white text-ink-900" : "border-white/10 bg-ink-700 text-white"}`}
          >
            Filters{active ? ` (${active})` : ""}
          </button>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <SearchField text={text} onText={setText} />
            <button
              type="button"
              aria-expanded={open}
              onClick={togglePanel}
              className="pressable tap inline-flex h-11 shrink-0 items-center justify-center rounded-full border border-white/10 bg-ink-700 px-3 text-sm font-semibold text-white md:hidden"
            >
              Filters{active ? ` (${active})` : ""}
            </button>
            <p className="hidden shrink-0 text-sm font-semibold tabular-nums text-ink-100 md:block">{countLabel}</p>
          </div>
          <p className="mt-1 text-xs font-medium tabular-nums text-ink-300 md:hidden">{countLabel}</p>
        </>
      )}

      <div id={vote ? "vote-filters" : undefined} className={panelClass}>
        <div className={vote ? "grid grid-cols-2 gap-2 sm:grid-cols-3" : "grid grid-cols-2 gap-2 sm:grid-cols-4"}>
          {vote ? null : (
            <BrandField filters={filters} brands={brands} facets={facets} onChange={onChange} className={`h-11 px-3 ${fieldClass}`} />
          )}
          <FormatField filters={filters} facets={facets} onChange={onChange} className={`${vote ? "h-9" : "h-11"} px-3 ${fieldClass}`} />
          <DateField label="From" value={filters.from} onChange={(value) => onChange({ from: value })} className={`${vote ? "h-9" : "h-11"} px-3 ${fieldClass}`} />
          <DateField label="To" value={filters.to} onChange={(value) => onChange({ to: value })} className={`${vote ? "h-9" : "h-11"} px-3 ${fieldClass}`} />
        </div>
        {vote ? null : <RangePills range={range} onPick={applyRange} />}
        <ChipRow
          label="Hook"
          values={HOOKS}
          selected={filters.hooks}
          counts={facets?.hook}
          onToggle={(value) => toggle("hook", value, filters.hooks)}
        />
        <ChipRow
          label="Angle"
          values={ANGLES}
          selected={filters.angles}
          counts={facets?.angle}
          onToggle={(value) => toggle("angle", value, filters.angles)}
        />
        <ChipRow
          label="Offer"
          values={OFFERS}
          selected={filters.offers}
          counts={facets?.offer}
          onToggle={(value) => toggle("offer", value, filters.offers)}
        />
      </div>

      {active > 0 ? (
        <div className={`${vote ? "mt-1.5" : "mt-2"} flex flex-wrap items-center gap-1.5`}>
          {filters.q ? <Dismiss compact={vote} onClick={() => onChange({ q: null })} label={filters.q} /> : null}
          {filters.brand ? <Dismiss compact={vote} onClick={() => onChange({ voteBrand: null })} label={brandName ?? filters.brand} /> : null}
          {filters.format ? <Dismiss compact={vote} onClick={() => onChange({ format: null })} label={FORMATS.find((item) => item.value === filters.format)?.label ?? filters.format} /> : null}
          {filters.from || filters.to ? (
            <Dismiss compact={vote} onClick={() => onChange({ from: null, to: null })} label={`${filters.from ?? "…"} – ${filters.to ?? "…"}`} />
          ) : null}
          {filters.hooks.map((value) => (
            <Dismiss compact={vote} key={value} label={value} onClick={() => toggle("hook", value, filters.hooks)} />
          ))}
          {filters.angles.map((value) => (
            <Dismiss compact={vote} key={value} label={value} onClick={() => toggle("angle", value, filters.angles)} />
          ))}
          {filters.offers.map((value) => (
            <Dismiss compact={vote} key={value} label={value} onClick={() => toggle("offer", value, filters.offers)} />
          ))}
          <button
            type="button"
            onClick={onClear}
            className={vote ? "pressable inline-flex h-7 items-center rounded-full px-2 text-xs font-semibold text-accent-soft" : "pressable tap rounded-full px-2 text-xs font-semibold text-accent-soft"}
          >
            Clear all
          </button>
        </div>
      ) : null}
    </div>
  );
}

function SearchField({ text, onText, compact = false }: { text: string; onText: (value: string) => void; compact?: boolean }) {
  return (
    <label className={compact ? "relative min-w-[8.5rem] flex-1" : "relative min-w-0 flex-1"}>
      <span className="sr-only">Search ads</span>
      <input
        value={text}
        onChange={(event) => onText(event.target.value)}
        placeholder="Search ads"
        className={
          compact
            ? `h-9 w-full px-3 ${fieldClass} placeholder:text-ink-300`
            : "h-11 w-full rounded-full border border-white/10 bg-ink-800 px-4 text-sm text-white outline-none placeholder:text-ink-300 focus:border-accent"
        }
      />
    </label>
  );
}

function BrandField({
  filters,
  brands,
  facets,
  onChange,
  className,
}: {
  filters: InsightQuery;
  brands: BrandRow[];
  facets?: InsightFacets | null;
  onChange: (patch: Patch) => void;
  className: string;
}) {
  return (
    <select
      aria-label="Brand"
      value={filters.brand ?? ""}
      onChange={(event) => onChange({ voteBrand: event.target.value || null })}
      className={className}
    >
      <option value="">All brands</option>
      {brands.map((brand) => (
        <option key={brand.slug} value={brand.slug}>
          {brand.name}
          {facets?.brand[brand.slug] != null ? ` (${facets.brand[brand.slug]})` : ""}
        </option>
      ))}
    </select>
  );
}

function FormatField({
  filters,
  facets,
  onChange,
  className,
}: {
  filters: InsightQuery;
  facets?: InsightFacets | null;
  onChange: (patch: Patch) => void;
  className: string;
}) {
  return (
    <select
      aria-label="Format"
      value={filters.format ?? ""}
      onChange={(event) => onChange({ format: event.target.value || null })}
      className={className}
    >
      {FORMATS.map((option) => (
        <option key={option.label} value={option.value}>
          {option.label}
          {option.value && facets ? ` (${facets.format[option.value] ?? 0})` : ""}
        </option>
      ))}
    </select>
  );
}

function DateField({
  label,
  value,
  onChange,
  className,
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  className: string;
}) {
  return (
    <input
      aria-label={label}
      type="date"
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value || null)}
      className={className}
    />
  );
}

function RangePills({
  range,
  onPick,
  compact = false,
}: {
  range: "7d" | "30d" | "all" | null;
  onPick: (days: number | null) => void;
  compact?: boolean;
}) {
  return (
    <div className={compact ? "flex shrink-0 gap-1" : "mt-2 flex flex-wrap gap-1.5"}>
      {(
        [
          ["7d", 7],
          ["30d", 30],
          ["All", null],
        ] as const
      ).map(([label, days]) => {
        const on = (days === 7 && range === "7d") || (days === 30 && range === "30d") || (days == null && range === "all");
        return (
          <button
            key={label}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(days)}
            className={
              compact
                ? `pressable inline-flex h-9 items-center rounded-full px-2.5 text-xs font-semibold ${on ? "bg-white text-ink-900" : "bg-white/10 text-ink-100"}`
                : `pressable tap rounded-full px-3 text-xs font-semibold ${on ? "bg-white text-ink-900" : "bg-white/10 text-ink-100"}`
            }
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function ChipRow({
  label,
  values,
  selected,
  counts,
  onToggle,
}: {
  label: string;
  values: readonly string[];
  selected: string[];
  counts?: Record<string, number>;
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
              {value}
              {count != null ? ` ${count}` : ""}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Dismiss({ label, onClick, compact = false }: { label: string; onClick: () => void; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        compact
          ? "pressable inline-flex h-7 items-center gap-1 rounded-full bg-white/10 px-2 text-xs font-semibold text-white"
          : "pressable tap inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 text-xs font-semibold text-white"
      }
    >
      <span className="max-w-[10rem] truncate">{label}</span>
      <span aria-hidden>×</span>
      <span className="sr-only">Remove {label}</span>
    </button>
  );
}
