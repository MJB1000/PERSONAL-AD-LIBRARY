import type { Ad } from "./types";

/** Structural view of one insight row. The loader's AdInsight satisfies this. */
export type InsightRow = {
  transcript: string;
  transcript_empty: boolean | null;
  tags: {
    hook: string | null;
    angles: string[];
    offer: string[];
    format: "image" | "video" | null;
    production: "ugc" | "produced" | null;
  };
};

/** Hooks the tagger is allowed to emit. Unknown values are ignored. */
export const HOOKS = [
  "problem/solution",
  "demo",
  "testimonial/UGC",
  "before-after",
  "unboxing",
  "founder story",
  "humour",
  "social proof",
  "comparison",
  "listicle",
  "lifestyle",
  "other",
] as const;

export const ANGLES = [
  "gifting",
  "durability",
  "convenience",
  "price/value",
  "quality",
  "identity/tribe",
  "health",
  "aesthetics",
  "comfort",
  "performance",
  "sustainability",
] as const;

export const OFFERS = [
  "none",
  "% off",
  "$ off",
  "free shipping",
  "free gift",
  "bundle",
  "BOGO",
  "sale/limited time",
] as const;

export const FORMAT_FILTERS = ["image", "video", "ugc", "produced"] as const;

export type Hook = (typeof HOOKS)[number];
export type Angle = (typeof ANGLES)[number];
export type Offer = (typeof OFFERS)[number];
export type FormatFilter = (typeof FORMAT_FILTERS)[number];

const HOOK_SET = new Set<string>(HOOKS);
const ANGLE_SET = new Set<string>(ANGLES);
const OFFER_SET = new Set<string>(OFFERS);
const FORMAT_SET = new Set<string>(FORMAT_FILTERS);

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

export type InsightQuery = {
  /** Raw query string, quotes still in place. */
  q: string;
  tokens: string[];
  brand: string | null;
  format: FormatFilter | null;
  from: string | null;
  to: string | null;
  hooks: string[];
  angles: string[];
  offers: string[];
};

export type InsightFacets = {
  hook: Record<string, number>;
  angle: Record<string, number>;
  offer: Record<string, number>;
  format: Record<FormatFilter, number>;
  brand: Record<string, number>;
};

export type InsightLookup = {
  insight: (adId: string) => InsightRow | null;
  /** Precomputed folded search text for this ad. */
  searchText: (ad: Ad) => string;
};

type OmitField = "text" | "brand" | "format" | "date" | "hook" | "angle" | "offer";

/** Case- and diacritic-insensitive fold. */
export function foldText(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function emptyInsightQuery(): InsightQuery {
  return {
    q: "",
    tokens: [],
    brand: null,
    format: null,
    from: null,
    to: null,
    hooks: [],
    angles: [],
    offers: [],
  };
}

function isRealYmd(value: string): boolean {
  const match = YMD.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function listParam(params: URLSearchParams, key: string, allowed: Set<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of params.getAll(key)) {
    for (const part of raw.split(",")) {
      const value = part.trim();
      if (!value || !allowed.has(value) || seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

/** Quotes are optional: they are stripped, then the rest is split on whitespace. */
export function searchTokens(q: string): string[] {
  const stripped = q.replace(/["“”'«»']/g, " ");
  return foldText(stripped)
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Filters from the page URL.
 * `brand` and `voteBrand` both select a brand; `brand` wins when both are set.
 * Unknown hook, angle, offer, and format values are dropped.
 */
export function parseInsightFilters(params: URLSearchParams): InsightQuery {
  const q = params.get("q") ?? "";
  const brand = params.get("brand") || params.get("voteBrand") || null;
  const formatRaw = params.get("format");
  const fromRaw = params.get("from");
  const toRaw = params.get("to");
  return {
    q,
    tokens: searchTokens(q),
    brand: brand && brand.trim() ? brand.trim() : null,
    format: formatRaw && FORMAT_SET.has(formatRaw) ? (formatRaw as FormatFilter) : null,
    from: fromRaw && isRealYmd(fromRaw) ? fromRaw : null,
    to: toRaw && isRealYmd(toRaw) ? toRaw : null,
    hooks: listParam(params, "hook", HOOK_SET),
    angles: listParam(params, "angle", ANGLE_SET),
    offers: listParam(params, "offer", OFFER_SET),
  };
}

/** Constraints other than brand. Brand stays on the existing vote-queue path. */
export function hasNonBrandFilters(filters: InsightQuery): boolean {
  return Boolean(
    filters.tokens.length ||
      filters.format ||
      filters.from ||
      filters.to ||
      filters.hooks.length ||
      filters.angles.length ||
      filters.offers.length
  );
}

export function hasAnyInsightFilter(filters: InsightQuery): boolean {
  return Boolean(filters.brand) || hasNonBrandFilters(filters);
}

/** Query string for list routes. Brand is sent as `brand`. */
export function filtersToQuery(filters: InsightQuery, extra?: Record<string, string | null | undefined>): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.brand) params.set("brand", filters.brand);
  if (filters.format) params.set("format", filters.format);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.hooks.length) params.set("hook", filters.hooks.join(","));
  if (filters.angles.length) params.set("angle", filters.angles.join(","));
  if (filters.offers.length) params.set("offer", filters.offers.join(","));
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value) params.set(key, value);
    }
  }
  return params.toString();
}

/** Melbourne calendar date for the quick range chips. */
export function melbourneToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function shiftYmd(ymd: string, days: number): string {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(year || 1970, (month || 1) - 1, day || 1));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** How many filter groups are on, for the "Filters (n)" button. */
export function activeFilterCount(filters: InsightQuery): number {
  let n = 0;
  if (filters.tokens.length) n += 1;
  if (filters.brand) n += 1;
  if (filters.format) n += 1;
  if (filters.from || filters.to) n += 1;
  if (filters.hooks.length) n += 1;
  if (filters.angles.length) n += 1;
  if (filters.offers.length) n += 1;
  return n;
}

/**
 * Calendar date of an ad start in Australia/Melbourne.
 * A bare YYYY-MM-DD is already that date. Anything else is an instant.
 */
export function melbourneYmd(start: string | null | undefined): string | null {
  if (!start) return null;
  if (isRealYmd(start)) return start;
  const parsed = Date.parse(start);
  if (!Number.isFinite(parsed)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(parsed));
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (!year || !month || !day) return null;
  return `${year}-${month}-${day}`;
}

function knownHook(insight: InsightRow | null): string | null {
  const hook = insight?.tags.hook;
  return hook && HOOK_SET.has(hook) ? hook : null;
}

function knownAngles(insight: InsightRow | null): string[] {
  return (insight?.tags.angles ?? []).filter((angle) => ANGLE_SET.has(angle));
}

function knownOffers(insight: InsightRow | null): string[] {
  return (insight?.tags.offer ?? []).filter((offer) => OFFER_SET.has(offer));
}

export function resolvedFormat(ad: Ad, insight: InsightRow | null): "image" | "video" {
  const tagged = insight?.tags.format;
  if (tagged === "image" || tagged === "video") return tagged;
  return ad.has_video ? "video" : "image";
}

export function resolvedProduction(
  insight: InsightRow | null,
  format: "image" | "video"
): "ugc" | "produced" | null {
  if (format !== "video") return null;
  const production = insight?.tags.production;
  return production === "ugc" || production === "produced" ? production : null;
}

function noOffer(offers: string[]): boolean {
  return offers.length === 0 || offers.every((offer) => offer === "none");
}

export function adMatches(
  ad: Ad,
  filters: InsightQuery,
  lookup: InsightLookup,
  omit?: OmitField
): boolean {
  if (omit !== "text" && filters.tokens.length) {
    const haystack = lookup.searchText(ad);
    for (const token of filters.tokens) {
      if (!haystack.includes(foldText(token))) return false;
    }
  }
  if (omit !== "brand" && filters.brand && ad.brand_slug !== filters.brand) return false;
  const insight = lookup.insight(ad.ad_id);
  if (omit !== "format" && filters.format) {
    const format = resolvedFormat(ad, insight);
    const production = resolvedProduction(insight, format);
    if (filters.format === "image" && format !== "image") return false;
    if (filters.format === "video" && format !== "video") return false;
    if (filters.format === "ugc" && production !== "ugc") return false;
    if (filters.format === "produced" && production !== "produced") return false;
  }
  if (omit !== "date" && (filters.from || filters.to)) {
    const ymd = melbourneYmd(ad.start_date);
    if (!ymd) return false;
    if (filters.from && ymd < filters.from) return false;
    if (filters.to && ymd > filters.to) return false;
  }
  if (omit !== "hook" && filters.hooks.length) {
    const hook = knownHook(insight);
    if (!hook || !filters.hooks.includes(hook)) return false;
  }
  if (omit !== "angle" && filters.angles.length) {
    const angles = knownAngles(insight);
    if (!filters.angles.some((angle) => angles.includes(angle))) return false;
  }
  if (omit !== "offer" && filters.offers.length) {
    const offers = knownOffers(insight);
    const hit = filters.offers.some((offer) =>
      offer === "none" ? noOffer(offers) : offers.includes(offer)
    );
    if (!hit) return false;
  }
  return true;
}

function blankFacets(): InsightFacets {
  const hook: Record<string, number> = {};
  const angle: Record<string, number> = {};
  const offer: Record<string, number> = {};
  for (const value of HOOKS) hook[value] = 0;
  for (const value of ANGLES) angle[value] = 0;
  for (const value of OFFERS) offer[value] = 0;
  return {
    hook,
    angle,
    offer,
    format: { image: 0, video: 0, ugc: 0, produced: 0 },
    brand: {},
  };
}

/**
 * Filter ads and count facets.
 * A facet's counts are taken over the set that matches every other field,
 * so the UI can show what each option would add.
 */
export function applyInsightFilters(
  ads: Ad[],
  filters: InsightQuery,
  lookup: InsightLookup
): { ads: Ad[]; facets: InsightFacets } {
  const matched: Ad[] = [];
  for (const ad of ads) {
    if (adMatches(ad, filters, lookup)) matched.push(ad);
  }
  const facets = blankFacets();
  const hookSet = ads.filter((ad) => adMatches(ad, filters, lookup, "hook"));
  const angleSet = ads.filter((ad) => adMatches(ad, filters, lookup, "angle"));
  const offerSet = ads.filter((ad) => adMatches(ad, filters, lookup, "offer"));
  const formatSet = ads.filter((ad) => adMatches(ad, filters, lookup, "format"));
  const brandSet = ads.filter((ad) => adMatches(ad, filters, lookup, "brand"));

  for (const ad of hookSet) {
    const hook = knownHook(lookup.insight(ad.ad_id));
    if (hook) facets.hook[hook] = (facets.hook[hook] ?? 0) + 1;
  }
  for (const ad of angleSet) {
    for (const angle of knownAngles(lookup.insight(ad.ad_id))) {
      facets.angle[angle] = (facets.angle[angle] ?? 0) + 1;
    }
  }
  for (const ad of offerSet) {
    const offers = knownOffers(lookup.insight(ad.ad_id));
    if (noOffer(offers)) facets.offer.none = (facets.offer.none ?? 0) + 1;
    const seen = new Set<string>();
    for (const offer of offers) {
      if (offer === "none" || seen.has(offer)) continue;
      seen.add(offer);
      facets.offer[offer] = (facets.offer[offer] ?? 0) + 1;
    }
  }
  for (const ad of formatSet) {
    const insight = lookup.insight(ad.ad_id);
    const format = resolvedFormat(ad, insight);
    facets.format[format] += 1;
    const production = resolvedProduction(insight, format);
    if (production) facets.format[production] += 1;
  }
  for (const ad of brandSet) {
    facets.brand[ad.brand_slug] = (facets.brand[ad.brand_slug] ?? 0) + 1;
  }
  return { ads: matched, facets };
}
