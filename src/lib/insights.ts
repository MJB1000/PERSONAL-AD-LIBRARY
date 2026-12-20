import { readFileSync, statSync } from "fs";
import path from "path";
import { foldText, type InsightLookup } from "./insightFilters";
import { presentInsight, type PublicInsight, type PublicTags } from "./insightCards";
import type { Ad } from "./types";

/**
 * Local transcripts and tags, keyed by ad_id.
 * The file is replaced wholesale by the box pipeline. Missing or extra ids
 * are normal: a future ad simply has no tags until the next file lands.
 * Dev re-reads when the file changes. Production reads once per process.
 * A missing or broken file becomes an empty map and never throws into a route.
 */

export type InsightTags = {
  hook: string | null;
  angles: string[];
  offer: string[];
  format: "image" | "video" | null;
  production: "ugc" | "produced" | null;
  source: string;
};

export type AdInsight = {
  transcript: string;
  transcript_empty: boolean | null;
  tags: InsightTags;
};

export type { PublicInsight, PublicTags };

type Cache = {
  insights: Map<string, AdInsight>;
  search: Map<string, string>;
};

const EMPTY_INSIGHTS = new Map<string, AdInsight>();

let prodCache: Cache | null = null;
let devCache: { key: string; cache: Cache } | null = null;

export function insightsFilePath(): string {
  return (
    process.env.AD_INSIGHTS_PATH ||
    path.join(process.cwd(), "public", "data", "ad-insights.json")
  );
}

function adsFilePath(): string {
  return path.join(process.cwd(), "public", "data", "ads.json");
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asFormat(value: unknown): "image" | "video" | null {
  return value === "image" || value === "video" ? value : null;
}

function asProduction(value: unknown): "ugc" | "produced" | null {
  return value === "ugc" || value === "produced" ? value : null;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

function parseTags(value: unknown): InsightTags {
  const tags = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const hook = asString(tags.hook).trim();
  return {
    hook: hook || null,
    angles: asStringList(tags.angles),
    offer: asStringList(tags.offer),
    format: asFormat(tags.format),
    production: asProduction(tags.production),
    source: asString(tags.source).trim() || "reviewed",
  };
}

function parseEntry(value: unknown): AdInsight | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const empty = row.transcript_empty;
  return {
    transcript: asString(row.transcript),
    transcript_empty: empty === true || empty === false || empty === null ? empty : null,
    tags: parseTags(row.tags),
  };
}

export function parseInsightsFile(raw: string): Map<string, AdInsight> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return new Map();
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return new Map();
  const ads = (data as { ads?: unknown }).ads;
  if (!ads || typeof ads !== "object" || Array.isArray(ads)) return new Map();
  const out = new Map<string, AdInsight>();
  for (const [adId, value] of Object.entries(ads)) {
    if (!adId) continue;
    const entry = parseEntry(value);
    if (entry) out.set(adId, entry);
  }
  return out;
}

function readAdsForSearch(): Ad[] {
  try {
    const data = JSON.parse(readFileSync(adsFilePath(), "utf8")) as unknown;
    return Array.isArray(data) ? (data as Ad[]) : [];
  } catch {
    return [];
  }
}

function composeSearch(ad: Ad, transcript: string): string {
  const parts = [
    ad.page_name,
    ad.brand_slug,
    ad.headline,
    ad.body,
    ad.description,
    ad.caption,
    ad.cta,
    transcript,
  ];
  const text = parts.filter((part): part is string => typeof part === "string" && part.length > 0).join(" ");
  return foldText(text);
}

function readFromDisk(): Cache {
  let insights = EMPTY_INSIGHTS;
  try {
    insights = parseInsightsFile(readFileSync(insightsFilePath(), "utf8"));
  } catch {
    insights = new Map();
  }
  const search = new Map<string, string>();
  for (const ad of readAdsForSearch()) {
    if (!ad || typeof ad.ad_id !== "string") continue;
    const transcript = insights.get(ad.ad_id)?.transcript ?? "";
    search.set(ad.ad_id, composeSearch(ad, transcript));
  }
  return { insights, search };
}

function mtime(file: string): string {
  try {
    return String(statSync(file).mtimeMs);
  } catch {
    return "missing";
  }
}

function load(): Cache {
  if (process.env.NODE_ENV === "production") {
    if (!prodCache) prodCache = readFromDisk();
    return prodCache;
  }
  const file = insightsFilePath();
  const key = `${file}\0${mtime(file)}\0${mtime(adsFilePath())}`;
  if (devCache && devCache.key === key) return devCache.cache;
  const cache = readFromDisk();
  devCache = { key, cache };
  return cache;
}

/** Every parsed insight row. Empty when the file is missing or unreadable. */
export function getInsights(): ReadonlyMap<string, AdInsight> {
  return load().insights;
}

/** Null when this ad has not been tagged yet. */
export function insightFor(adId: string): AdInsight | null {
  return load().insights.get(adId) ?? null;
}

/**
 * Folded search text for one ad: brand, copy, and transcript.
 * Built with the insight file and reused for the life of the process in production.
 */
export function searchTextFor(adId: string): string {
  return load().search.get(adId) ?? "";
}

/** One snapshot of the insight file and the precomputed search text. */
export function insightLookup(): InsightLookup {
  const cache = load();
  return {
    insight: (adId) => cache.insights.get(adId) ?? null,
    searchText: (ad) => cache.search.get(ad.ad_id) ?? "",
  };
}

/** Fields safe to put on a list card. The transcript body stays off this object. */
export function publicInsight(adId: string, insights: ReadonlyMap<string, AdInsight> = load().insights): PublicInsight {
  return presentInsight(insights.get(adId));
}

export function transcriptFor(adId: string): string | null {
  const row = insightFor(adId);
  if (!row || row.transcript_empty !== false) return null;
  const text = row.transcript.trim();
  return text.length > 0 ? row.transcript : null;
}
