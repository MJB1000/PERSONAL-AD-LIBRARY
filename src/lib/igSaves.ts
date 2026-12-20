import { GetObjectCommand } from "@aws-sdk/client-s3";
import {
  IG_CREATIVE_FORMATS,
  IG_CTA_TYPES,
  type IgAccountType,
  type IgBrand,
  type IgBrandCandidate,
  type IgCreative,
  type IgCreativeFormat,
  type IgCta,
  type IgCtaType,
  type IgExtract,
  type IgOcr,
  type IgOfferSnippet,
  type IgPerson,
  type IgProduct,
  type IgSaveLink,
  type IgSaveRecord,
  type IgTags,
  type IgTextSource,
} from "./igFeed";
import { IG_ID } from "./igQueue";
import {
  getR2Bucket,
  getR2Client,
  isR2Configured,
  isR2NotFound,
  s3ErrorMessage,
  sdkBodyText,
} from "./r2";

/** Processed Instagram saves. The box writes this file. The viewer only reads it. */
export const IG_SAVES_PATH = "_viewer/ig-saves.json";

const CACHE_MS = 15_000;

export type IgSavesSource = "primary" | "missing" | "corrupt";

export type IgSavesSnapshot = {
  items: Record<string, IgSaveRecord>;
  updated_at: string | null;
  source: IgSavesSource;
};

type CacheEntry = { at: number; snapshot: IgSavesSnapshot };

let cache: CacheEntry | null = null;
let corruptAnnounced = false;

export function resetIgSavesCache(): void {
  cache = null;
  corruptAnnounced = false;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const CTA_SET = new Set<string>(IG_CTA_TYPES);
const CREATIVE_SET = new Set<string>(IG_CREATIVE_FORMATS);
const TEXT_SOURCES = new Set<string>(["caption", "voice track", "on-screen text"]);

function clip(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function stringList(value: unknown, itemMax: number, countMax: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const next = clip(item, itemMax);
    if (!next) continue;
    out.push(next);
    if (out.length >= countMax) break;
  }
  return out;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function handleOf(value: unknown): string | null {
  const text = clip(value, 40);
  if (!text) return null;
  const handle = text.replace(/^@+/, "");
  if (!/^[A-Za-z0-9._]{1,30}$/.test(handle)) return null;
  return handle;
}

function catalogOf(value: unknown): string | null {
  const text = clip(value, 80);
  if (!text) return null;
  const slug = text.toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(slug)) return null;
  return slug;
}

function textSource(value: unknown): IgTextSource | null {
  return typeof value === "string" && TEXT_SOURCES.has(value) ? (value as IgTextSource) : null;
}

function evidenceOf(value: unknown): string[] {
  return stringList(value, 240, 12);
}

function brandOf(value: unknown): IgBrand | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const name = clip(row.name, 80);
  if (!name) return null;
  const confidence = row.confidence === "high" || row.confidence === "medium" ? row.confidence : null;
  return {
    name,
    handle: handleOf(row.handle),
    confidence,
    score: finiteNumber(row.score),
    catalog_brand: catalogOf(row.catalog_brand),
    evidence: evidenceOf(row.evidence),
  };
}

function candidatesOf(value: unknown): IgBrandCandidate[] {
  if (!Array.isArray(value)) return [];
  const out: IgBrandCandidate[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const name = clip(row.name, 80);
    if (!name) continue;
    out.push({
      name,
      handle: handleOf(row.handle),
      catalog_brand: catalogOf(row.catalog_brand),
      score: finiteNumber(row.score),
      evidence: evidenceOf(row.evidence),
    });
    if (out.length >= 8) break;
  }
  return out;
}

function productsOf(value: unknown): IgProduct[] {
  if (!Array.isArray(value)) return [];
  const out: IgProduct[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const name = clip(row.name, 80);
    if (!name) continue;
    if (row.kind !== "item" && row.kind !== "named") continue;
    const count = finiteNumber(row.count);
    out.push({
      name,
      kind: row.kind,
      sources: stringList(row.sources, 40, 8),
      count: count != null && count >= 0 ? Math.min(999, Math.round(count)) : 1,
    });
    if (out.length >= 6) break;
  }
  return out;
}

function ctasOf(value: unknown): IgCta[] {
  if (!Array.isArray(value)) return [];
  const out: IgCta[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.type !== "string" || !CTA_SET.has(row.type)) continue;
    out.push({
      type: row.type as IgCtaType,
      source: textSource(row.source),
      text: clip(row.text, 280) ?? "",
    });
    if (out.length >= 8) break;
  }
  return out;
}

function linksOf(value: unknown): IgSaveLink[] {
  if (!Array.isArray(value)) return [];
  const out: IgSaveLink[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const url = clip(row.url, 500);
    if (!url) continue;
    out.push({ url, source: clip(row.source, 40) });
    if (out.length >= 8) break;
  }
  return out;
}

function codesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const code = item.trim().toUpperCase();
    if (!/^[A-Z0-9]{2,32}$/.test(code) || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
    if (out.length >= 8) break;
  }
  return out;
}

function offersOf(value: unknown): IgOfferSnippet[] {
  if (!Array.isArray(value)) return [];
  const out: IgOfferSnippet[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const text = clip(row.text, 280);
    if (!text) continue;
    out.push({
      type: clip(row.type, 80) ?? "",
      source: clip(row.source, 40),
      text,
    });
    if (out.length >= 6) break;
  }
  return out;
}

function accountOf(value: unknown): IgAccountType | null {
  return value === "brand" || value === "creator" || value === "unknown" ? value : null;
}

function peopleOf(value: unknown): IgPerson[] {
  if (!Array.isArray(value)) return [];
  const out: IgPerson[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const username = handleOf(row.username);
    if (!username) continue;
    out.push({
      username,
      full_name: clip(row.full_name, 80),
      verified: row.verified === true,
    });
    if (out.length >= 20) break;
  }
  return out;
}

function mentionsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const handle = handleOf(item);
    if (!handle) continue;
    const key = handle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(handle);
    if (out.length >= 20) break;
  }
  return out;
}

function creativeOf(value: unknown): IgCreative | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const format: IgCreativeFormat[] = [];
  if (Array.isArray(row.format)) {
    for (const item of row.format) {
      if (typeof item !== "string" || !CREATIVE_SET.has(item)) continue;
      const next = item as IgCreativeFormat;
      if (!format.includes(next)) format.push(next);
      if (format.length >= 6) break;
    }
  }
  const hookSource = textSource(row.hook_source);
  const faces = typeof row.faces === "string" && /^\d{1,4}\/\d{1,4}$/.test(row.faces.trim()) ? row.faces.trim() : null;
  const creative: IgCreative = {
    format,
    format_basis: stringList(row.format_basis, 160, 8),
    hook_text: clip(row.hook_text, 400),
    hook_source: hookSource,
    has_speech: row.has_speech === true || row.has_speech === false ? row.has_speech : null,
    faces,
  };
  if (
    creative.format.length === 0 &&
    creative.format_basis.length === 0 &&
    !creative.hook_text &&
    !creative.hook_source &&
    creative.has_speech == null &&
    !creative.faces
  ) {
    return null;
  }
  return creative;
}

function ocrOf(value: unknown): IgOcr | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const frames = finiteNumber(row.frames);
  const withText = finiteNumber(row.frames_with_text);
  const ocr: IgOcr = {
    engine: clip(row.engine, 40),
    frames: frames != null && frames >= 0 ? Math.min(999, Math.round(frames)) : null,
    frames_with_text: withText != null && withText >= 0 ? Math.min(999, Math.round(withText)) : null,
  };
  if (!ocr.engine && ocr.frames == null && ocr.frames_with_text == null) return null;
  return ocr;
}

function extractOf(value: unknown): IgExtract | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.version !== 1) return null;
  const inputs =
    row.inputs === "caption+transcript" || row.inputs === "caption+transcript+frames" ? row.inputs : null;
  const seconds = finiteNumber(row.seconds);
  const extract: IgExtract = {
    version: 1,
    at: clip(row.at, 40),
    inputs,
    seconds: seconds != null && seconds >= 0 ? Math.min(1_000_000, seconds) : null,
  };
  if (row.reviewed === true) extract.reviewed = true;
  return extract;
}

function tagsOf(value: unknown): IgTags | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  return {
    hook: text(row.hook),
    angles: Array.isArray(row.angles) ? row.angles.filter((item): item is string => typeof item === "string") : [],
    offer: Array.isArray(row.offer) ? row.offer.filter((item): item is string => typeof item === "string") : [],
    format: text(row.format),
    production: text(row.production),
    source: text(row.source),
  };
}

function normalizeSave(id: string, value: unknown): IgSaveRecord | null {
  if (!IG_ID.test(id) || !value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const type = row.type === "video" || row.type === "image" || row.type === "carousel" ? row.type : null;
  const slides: { type: string; src: string; poster?: string }[] = [];
  if (Array.isArray(row.slides)) {
    for (const slide of row.slides) {
      if (!slide || typeof slide !== "object") continue;
      const item = slide as Record<string, unknown>;
      if (typeof item.src !== "string") continue;
      if (item.type !== "image" && item.type !== "video") continue;
      const next: { type: string; src: string; poster?: string } = { type: item.type, src: item.src };
      if (typeof item.poster === "string") next.poster = item.poster;
      slides.push(next);
    }
  }
  const hashtags = Array.isArray(row.hashtags)
    ? row.hashtags.filter((item): item is string => typeof item === "string")
    : [];
  const empty = row.transcript_empty;
  return {
    id,
    shortcode: text(row.shortcode),
    url: text(row.url) ?? "",
    source: text(row.source),
    collection: text(row.collection),
    shared_at: text(row.shared_at),
    processed_at: text(row.processed_at),
    status: text(row.status) ?? "",
    error: text(row.error),
    attempts: typeof row.attempts === "number" && Number.isFinite(row.attempts) ? row.attempts : 0,
    type,
    owner_username: text(row.owner_username),
    owner_full_name: text(row.owner_full_name),
    caption: text(row.caption) ?? "",
    posted_at: text(row.posted_at),
    hashtags,
    paid_partnership: row.paid_partnership === true,
    likes: numberOrNull(row.likes),
    views: numberOrNull(row.views),
    video_duration: numberOrNull(row.video_duration),
    poster: text(row.poster),
    slides,
    transcript: text(row.transcript) ?? "",
    transcript_empty: empty === true || empty === false ? empty : null,
    tags: tagsOf(row.tags),
    brand: brandOf(row.brand),
    brand_candidates: candidatesOf(row.brand_candidates),
    products: productsOf(row.products),
    on_screen_text: stringList(row.on_screen_text, 160, 40),
    ocr: ocrOf(row.ocr),
    cta: ctasOf(row.cta),
    links: linksOf(row.links),
    discount_codes: codesOf(row.discount_codes),
    offer_text: offersOf(row.offer_text),
    account_type: accountOf(row.account_type),
    account_evidence: stringList(row.account_evidence, 200, 12),
    ad_disclosure: stringList(row.ad_disclosure, 64, 12),
    creative: creativeOf(row.creative),
    mentions: mentionsOf(row.mentions),
    tagged_users: peopleOf(row.tagged_users),
    coauthors: peopleOf(row.coauthors),
    location: clip(row.location, 120),
    extract: extractOf(row.extract),
  };
}

/** Null when the document is not JSON of the expected shape. */
export function parseIgSaves(raw: string): { updated_at: string | null; items: Record<string, IgSaveRecord> } | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (record.items == null) return { updated_at: text(record.updated_at), items: {} };
  if (typeof record.items !== "object" || Array.isArray(record.items)) return null;
  const items: Record<string, IgSaveRecord> = {};
  for (const [key, value] of Object.entries(record.items as Record<string, unknown>)) {
    const save = normalizeSave(key, value);
    if (save) items[save.id] = save;
  }
  return { updated_at: text(record.updated_at), items };
}

function remember(snapshot: IgSavesSnapshot): IgSavesSnapshot {
  if (process.env.NODE_ENV !== "development") cache = { at: Date.now(), snapshot };
  return snapshot;
}

function announceCorrupt(): void {
  if (corruptAnnounced) return;
  corruptAnnounced = true;
  console.error("ig saves are corrupt");
}

/**
 * Read the box's saves file. Missing and corrupt both become an empty map.
 * Production caches the snapshot for 15 seconds. Development does not.
 * This never throws.
 */
export async function readIgSaves(): Promise<IgSavesSnapshot> {
  if (process.env.NODE_ENV !== "development" && cache && Date.now() - cache.at < CACHE_MS) {
    return cache.snapshot;
  }
  if (!isR2Configured()) {
    return remember({ items: {}, updated_at: null, source: "missing" });
  }
  try {
    const result = await getR2Client().send(
      new GetObjectCommand({ Bucket: getR2Bucket(), Key: IG_SAVES_PATH })
    );
    const body = await sdkBodyText(result.Body);
    if (body == null) {
      announceCorrupt();
      return remember({ items: {}, updated_at: null, source: "corrupt" });
    }
    const parsed = parseIgSaves(body);
    if (!parsed) {
      announceCorrupt();
      return remember({ items: {}, updated_at: null, source: "corrupt" });
    }
    corruptAnnounced = false;
    return remember({ items: parsed.items, updated_at: parsed.updated_at, source: "primary" });
  } catch (err) {
    if (isR2NotFound(err)) {
      corruptAnnounced = false;
      return remember({ items: {}, updated_at: null, source: "missing" });
    }
    console.error("ig saves unreadable", s3ErrorMessage(err));
    return remember({ items: {}, updated_at: null, source: "corrupt" });
  }
}
