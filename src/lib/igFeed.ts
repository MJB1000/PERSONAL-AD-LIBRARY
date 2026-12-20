import { ANGLES, HOOKS, OFFERS, foldText, searchTokens } from "./insightFilters";
import { embedUrl, parseIgUrl, type IgKind } from "./igUrl";
import type { IgQueueItem, IgQueueState } from "./igQueue";

/** Media the box uploaded. Anything else is dropped before it reaches the client. */
export const IG_MEDIA_KEY =
  /^ig\/[A-Za-z0-9_-]{5,64}\/(poster\.jpg|video-\d{1,2}\.mp4|image-\d{1,2}\.jpg)$/;

export type IgCardStatus = "processing" | "ready" | "unavailable" | "failed";

export type IgFormat = "image" | "video" | "carousel" | "ugc";

export type IgTags = {
  hook: string | null;
  angles: string[];
  offer: string[];
  format: string | null;
  production: string | null;
  source: string | null;
};

export type IgSlide = {
  type: "image" | "video";
  src: string;
  poster?: string;
};

export const IG_CTA_TYPES = [
  "link in bio",
  "shop now",
  "use code",
  "comment / dm",
  "follow",
  "save / share",
  "sign up",
  "learn more",
] as const;

export type IgCtaType = (typeof IG_CTA_TYPES)[number];
export type IgTextSource = "caption" | "voice track" | "on-screen text";
export type IgAccountType = "brand" | "creator" | "unknown";
export type IgConfidence = "high" | "medium";

export const IG_CREATIVE_FORMATS = [
  "talking head",
  "voiceover / b-roll",
  "no speech (music only)",
  "text-led / captions",
  "carousel",
  "static image",
] as const;

export type IgCreativeFormat = (typeof IG_CREATIVE_FORMATS)[number];

export type IgBrand = {
  name: string;
  handle: string | null;
  confidence: IgConfidence | null;
  score: number | null;
  catalog_brand: string | null;
  evidence: string[];
};

export type IgBrandCandidate = {
  name: string;
  handle: string | null;
  catalog_brand: string | null;
  score: number | null;
  evidence: string[];
};

export type IgProduct = {
  name: string;
  kind: "item" | "named";
  sources: string[];
  count: number;
};

export type IgOcr = {
  engine: string | null;
  frames: number | null;
  frames_with_text: number | null;
};

export type IgCta = {
  type: IgCtaType;
  source: IgTextSource | null;
  text: string;
};

export type IgSaveLink = {
  url: string;
  source: string | null;
};

export type IgCardLink = {
  host: string;
  href: string;
};

export type IgOfferSnippet = {
  type: string;
  source: string | null;
  text: string;
};

export type IgPerson = {
  username: string;
  full_name: string | null;
  verified: boolean;
};

export type IgCreative = {
  format: IgCreativeFormat[];
  format_basis: string[];
  hook_text: string | null;
  hook_source: IgTextSource | null;
  has_speech: boolean | null;
  faces: string | null;
};

export type IgExtract = {
  version: 1;
  at: string | null;
  inputs: "caption+transcript" | "caption+transcript+frames" | null;
  seconds: number | null;
  reviewed?: true;
};

export type IgCard = {
  id: string;
  url: string;
  kind: IgKind;
  /** On-demand preview only. Cards never mount this inline. */
  embed_url: string | null;
  status: IgCardStatus;
  note: string;
  shared_at: string | null;
  source: string | null;
  collection: string | null;
  owner_username: string | null;
  owner_full_name: string | null;
  caption: string;
  posted_at: string | null;
  type: "video" | "image" | "carousel" | null;
  poster_url: string | null;
  slides: IgSlide[];
  tags: IgTags | null;
  has_transcript: boolean;
  transcript_empty: boolean | null;
  video_duration: number | null;
  views: number | null;
  likes: number | null;
  paid_partnership: boolean;
  hashtags: string[];
  error: string | null;
  brand: IgBrand | null;
  brand_candidates: IgBrandCandidate[];
  brand_label: string | null;
  brand_key: string | null;
  products: IgProduct[];
  on_screen_text: string[];
  ocr: IgOcr | null;
  cta: IgCta[];
  links: IgCardLink[];
  discount_codes: string[];
  offer_text: IgOfferSnippet[];
  account_type: IgAccountType | null;
  account_evidence: string[];
  ad_disclosure: string[];
  creative: IgCreative | null;
  mentions: string[];
  tagged_users: IgPerson[];
  coauthors: IgPerson[];
  location: string | null;
  extract: IgExtract | null;
};

/** Processed record written by the box. Transcript stays server-side. */
export type IgSaveRecord = {
  id: string;
  shortcode: string | null;
  url: string;
  source: string | null;
  collection: string | null;
  shared_at: string | null;
  processed_at: string | null;
  status: string;
  error: string | null;
  attempts: number;
  type: "video" | "image" | "carousel" | null;
  owner_username: string | null;
  owner_full_name: string | null;
  caption: string;
  posted_at: string | null;
  hashtags: string[];
  paid_partnership: boolean;
  likes: number | null;
  views: number | null;
  video_duration: number | null;
  poster: string | null;
  slides: { type: string; src: string; poster?: string }[];
  transcript: string;
  transcript_empty: boolean | null;
  tags: IgTags | null;
  brand: IgBrand | null;
  brand_candidates: IgBrandCandidate[];
  products: IgProduct[];
  on_screen_text: string[];
  ocr: IgOcr | null;
  cta: IgCta[];
  links: IgSaveLink[];
  discount_codes: string[];
  offer_text: IgOfferSnippet[];
  account_type: IgAccountType | null;
  account_evidence: string[];
  ad_disclosure: string[];
  creative: IgCreative | null;
  mentions: string[];
  tagged_users: IgPerson[];
  coauthors: IgPerson[];
  location: string | null;
  extract: IgExtract | null;
};

export type IgSavesMap = {
  items: Record<string, IgSaveRecord>;
};

export type IgFilters = {
  q: string;
  tokens: string[];
  format: IgFormat | null;
  hooks: string[];
  angles: string[];
  offers: string[];
  collection: string | null;
  status: IgCardStatus | null;
  brands: string[];
  products: string[];
  accounts: Array<"brand" | "creator">;
  ctas: IgCtaType[];
  code: boolean;
};

export type IgCountFacet = { key: string; label: string; count: number };

export type IgFacets = {
  hook: Record<string, number>;
  angle: Record<string, number>;
  offer: Record<string, number>;
  format: Record<IgFormat, number>;
  collection: Record<string, number>;
  brand: IgCountFacet[];
  product: IgCountFacet[];
  account: { brand: number; creator: number };
  cta: Record<string, number>;
  code: number;
};

export type IgFeed = {
  items: IgCard[];
  total: number;
  facets: IgFacets;
  collections: string[];
  processing: number;
};

const HOOK_SET = new Set<string>(HOOKS);
const ANGLE_SET = new Set<string>(ANGLES);
const OFFER_SET = new Set<string>(OFFERS);
const FORMAT_SET = new Set<IgFormat>(["image", "video", "carousel", "ugc"]);
const STATUS_SET = new Set<IgCardStatus>(["processing", "ready", "unavailable", "failed"]);
const CTA_SET = new Set<string>(IG_CTA_TYPES);
const ACCOUNT_SET = new Set<string>(["brand", "creator"]);

type OmitField =
  | "q"
  | "format"
  | "hook"
  | "angle"
  | "offer"
  | "collection"
  | "status"
  | "brand"
  | "product"
  | "account"
  | "cta"
  | "code";

type Built = IgCard & { search: string; sortAt: number };

const LINE_CAP = 160;
const LINE_COUNT = 40;

export function normaliseBrandKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function brandKeyOf(brand: IgBrand | null): string | null {
  if (!brand) return null;
  if (brand.catalog_brand) {
    const fromCatalog = normaliseBrandKey(brand.catalog_brand);
    if (fromCatalog) return fromCatalog;
  }
  const fromName = normaliseBrandKey(brand.name);
  return fromName || null;
}

export function blankIgCard(partial: Partial<IgCard> & Pick<IgCard, "id">): IgCard {
  return {
    id: partial.id,
    url: partial.url ?? "",
    kind: partial.kind ?? "p",
    embed_url: partial.embed_url ?? null,
    status: partial.status ?? "processing",
    note: partial.note ?? "",
    shared_at: partial.shared_at ?? null,
    source: partial.source ?? null,
    collection: partial.collection ?? null,
    owner_username: partial.owner_username ?? null,
    owner_full_name: partial.owner_full_name ?? null,
    caption: partial.caption ?? "",
    posted_at: partial.posted_at ?? null,
    type: partial.type ?? null,
    poster_url: partial.poster_url ?? null,
    slides: partial.slides ?? [],
    tags: partial.tags ?? null,
    has_transcript: partial.has_transcript ?? false,
    transcript_empty: partial.transcript_empty ?? null,
    video_duration: partial.video_duration ?? null,
    views: partial.views ?? null,
    likes: partial.likes ?? null,
    paid_partnership: partial.paid_partnership ?? false,
    hashtags: partial.hashtags ?? [],
    error: partial.error ?? null,
    brand: partial.brand ?? null,
    brand_candidates: partial.brand_candidates ?? [],
    brand_label: partial.brand_label ?? null,
    brand_key: partial.brand_key ?? null,
    products: partial.products ?? [],
    on_screen_text: partial.on_screen_text ?? [],
    ocr: partial.ocr ?? null,
    cta: partial.cta ?? [],
    links: partial.links ?? [],
    discount_codes: partial.discount_codes ?? [],
    offer_text: partial.offer_text ?? [],
    account_type: partial.account_type ?? null,
    account_evidence: partial.account_evidence ?? [],
    ad_disclosure: partial.ad_disclosure ?? [],
    creative: partial.creative ?? null,
    mentions: partial.mentions ?? [],
    tagged_users: partial.tagged_users ?? [],
    coauthors: partial.coauthors ?? [],
    location: partial.location ?? null,
    extract: partial.extract ?? null,
  };
}

function listMapped(params: URLSearchParams, key: string, map: (value: string) => string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of params.getAll(key)) {
    for (const part of raw.split(",")) {
      const value = map(part);
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

function listParam(params: URLSearchParams, key: string, allowed: Set<string>): string[] {
  return listMapped(params, key, (part) => {
    const value = part.trim();
    return value && allowed.has(value) ? value : null;
  });
}

function brandToken(part: string): string | null {
  const value = part.trim().toLowerCase();
  if (value === "none") return "none";
  return /^[a-z0-9]{1,80}$/.test(value) ? value : null;
}

function productToken(part: string): string | null {
  const value = part.trim().toLowerCase();
  if (!value || value.length > 80) return null;
  if (/[\u0000-\u001f]/.test(value)) return null;
  return value;
}

export function emptyIgFilters(): IgFilters {
  return {
    q: "",
    tokens: [],
    format: null,
    hooks: [],
    angles: [],
    offers: [],
    collection: null,
    status: null,
    brands: [],
    products: [],
    accounts: [],
    ctas: [],
    code: false,
  };
}

export function parseIgFilters(params: URLSearchParams): IgFilters {
  const q = params.get("q") ?? "";
  const formatRaw = params.get("format");
  const statusRaw = params.get("status");
  const collection = params.get("collection")?.trim() || null;
  const codeValues = params.getAll("code").flatMap((value) => value.split(","));
  return {
    q,
    tokens: searchTokens(q),
    format: formatRaw && FORMAT_SET.has(formatRaw as IgFormat) ? (formatRaw as IgFormat) : null,
    hooks: listParam(params, "hook", HOOK_SET),
    angles: listParam(params, "angle", ANGLE_SET),
    offers: listParam(params, "offer", OFFER_SET),
    collection,
    status: statusRaw && STATUS_SET.has(statusRaw as IgCardStatus) ? (statusRaw as IgCardStatus) : null,
    brands: listMapped(params, "brand", brandToken),
    products: listMapped(params, "product", productToken),
    accounts: listMapped(params, "account", (part) => {
      const value = part.trim().toLowerCase();
      return ACCOUNT_SET.has(value) ? (value as "brand" | "creator") : null;
    }) as Array<"brand" | "creator">,
    ctas: listMapped(params, "cta", (part) => {
      const value = part.trim().toLowerCase();
      return CTA_SET.has(value) ? (value as IgCtaType) : null;
    }) as IgCtaType[],
    code: codeValues.some((value) => value.trim() === "1"),
  };
}

export function igMediaUrl(key: unknown): string | null {
  if (typeof key !== "string" || !IG_MEDIA_KEY.test(key)) return null;
  return `/media/${key}`;
}

function cleanTags(tags: IgTags | null): IgTags | null {
  if (!tags) return null;
  const hook = tags.hook && HOOK_SET.has(tags.hook) ? tags.hook : null;
  const angles = tags.angles.filter((angle) => ANGLE_SET.has(angle));
  const offer = tags.offer.filter((offer) => OFFER_SET.has(offer));
  const format = tags.format === "image" || tags.format === "video" ? tags.format : null;
  const production =
    tags.production === "ugc" || tags.production === "produced" ? tags.production : null;
  if (!hook && angles.length === 0 && offer.length === 0 && !format && !production) return null;
  return { hook, angles, offer, format, production, source: tags.source };
}

function cardStatus(save: IgSaveRecord | undefined): IgCardStatus {
  if (!save) return "processing";
  if (save.status === "ready") return "ready";
  const attempts = Number.isFinite(save.attempts) ? save.attempts : 0;
  if (attempts < 3) return "processing";
  if (save.status === "unavailable") return "unavailable";
  return "failed";
}

function slidesFor(save: IgSaveRecord | undefined): IgSlide[] {
  if (!save) return [];
  const slides: IgSlide[] = [];
  for (const slide of save.slides) {
    if (slide.type !== "image" && slide.type !== "video") continue;
    const src = igMediaUrl(slide.src);
    if (!src) continue;
    const poster = igMediaUrl(slide.poster);
    const next: IgSlide = { type: slide.type, src };
    if (poster) next.poster = poster;
    slides.push(next);
  }
  return slides;
}

function stamp(value: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function capLines(lines: string[] | undefined): string[] {
  if (!lines) return [];
  const out: string[] = [];
  for (const line of lines) {
    if (typeof line !== "string") continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    out.push(trimmed.slice(0, LINE_CAP));
    if (out.length >= LINE_COUNT) break;
  }
  return out;
}

function linkCard(raw: string): IgCardLink | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      const host = url.hostname.replace(/^www\./i, "");
      if (!host || !host.includes(".")) return null;
      return { host, href: url.toString() };
    } catch {
      return null;
    }
  }
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(trimmed) && !trimmed.includes("@")) {
    const host = trimmed.split("/")[0].replace(/^www\./i, "").toLowerCase();
    if (!host || !host.includes(".")) return null;
    return { host, href: `https://${host}` };
  }
  return null;
}

function cardLinks(links: IgSaveLink[] | undefined): IgCardLink[] {
  const out: IgCardLink[] = [];
  const seen = new Set<string>();
  for (const link of links ?? []) {
    const built = linkCard(link.url);
    if (!built) continue;
    const key = built.host.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(built);
    if (out.length >= 8) break;
  }
  return out;
}

function canonicalOpen(raw: string): { url: string; embed_url: string | null; kind: IgKind | null } {
  const parsed = raw ? parseIgUrl(raw) : null;
  if (!parsed) return { url: raw, embed_url: null, kind: null };
  return { url: parsed.url, embed_url: embedUrl(parsed), kind: parsed.kind };
}

function isUgc(card: Pick<IgCard, "tags" | "account_type" | "creative">): boolean {
  if (card.tags?.production === "ugc") return true;
  if (card.account_type !== "creator") return false;
  return (card.creative?.format ?? []).some(
    (format) => format === "talking head" || format === "voiceover / b-roll"
  );
}

function buildCard(id: string, queueItem: IgQueueItem | undefined, save: IgSaveRecord | undefined): Built {
  const rawUrl = (save?.url ? save.url : queueItem?.url) || "";
  const canon = canonicalOpen(rawUrl);
  const kind: IgKind = canon.kind ?? queueItem?.kind ?? "p";
  const shared = queueItem?.shared_at ?? save?.shared_at ?? null;
  const sortRaw = shared ?? save?.processed_at ?? save?.posted_at ?? null;
  const tags = cleanTags(save?.tags ?? null);
  const transcript = save?.transcript ?? "";
  const hashtags = save?.hashtags ?? [];
  const collection = save?.collection ?? null;
  const note = queueItem?.note ?? "";
  const brand = save?.brand ?? null;
  const products = (save?.products ?? []).slice(0, 6);
  const onScreen = capLines(save?.on_screen_text);
  const links = cardLinks(save?.links);
  const codes = save?.discount_codes ?? [];
  const ctas = save?.cta ?? [];
  const offers = save?.offer_text ?? [];
  const creative = save?.creative ?? null;
  const tagged = save?.tagged_users ?? [];
  const coauthors = save?.coauthors ?? [];
  const mentions = save?.mentions ?? [];
  const accountType = save?.account_type ?? null;
  const search = foldText(
    [
      save?.caption ?? "",
      save?.owner_username ?? "",
      save?.owner_full_name ?? "",
      note,
      transcript,
      hashtags.join(" "),
      collection ?? "",
      brand?.name ?? "",
      brand?.handle ?? "",
      products.map((product) => product.name).join(" "),
      codes.join(" "),
      onScreen.join(" "),
      links.map((link) => link.host).join(" "),
      ctas.map((item) => item.type).join(" "),
      creative?.hook_text ?? "",
      (creative?.format ?? []).join(" "),
      accountType ?? "",
      tagged.flatMap((person) => [person.username, person.full_name ?? ""]).join(" "),
      mentions.join(" "),
      save?.location ?? "",
      offers.map((item) => item.text).join(" "),
    ].join("\n")
  );
  const card: IgCard = {
    id,
    url: canon.url || rawUrl,
    kind,
    embed_url: canon.embed_url,
    status: cardStatus(save),
    note,
    shared_at: shared,
    source: queueItem?.source ?? save?.source ?? null,
    collection,
    owner_username: save?.owner_username ?? null,
    owner_full_name: save?.owner_full_name ?? null,
    caption: save?.caption ?? "",
    posted_at: save?.posted_at ?? null,
    type: save?.type ?? null,
    poster_url: igMediaUrl(save?.poster),
    slides: slidesFor(save),
    tags,
    has_transcript: transcript.trim().length > 0,
    transcript_empty: save ? save.transcript_empty : null,
    video_duration: save?.video_duration ?? null,
    views: save?.views ?? null,
    likes: save?.likes ?? null,
    paid_partnership: save?.paid_partnership ?? false,
    hashtags,
    error: save?.error ?? null,
    brand,
    brand_candidates: save?.brand_candidates ?? [],
    brand_label: brand?.name ?? null,
    brand_key: brandKeyOf(brand),
    products,
    on_screen_text: onScreen,
    ocr: save?.ocr ?? null,
    cta: ctas,
    links,
    discount_codes: codes,
    offer_text: offers,
    account_type: accountType,
    account_evidence: save?.account_evidence ?? [],
    ad_disclosure: save?.ad_disclosure ?? [],
    creative,
    mentions,
    tagged_users: tagged,
    coauthors,
    location: save?.location ?? null,
    extract: save?.extract ?? null,
  };
  return { ...card, search, sortAt: stamp(sortRaw) };
}

function noOffer(offers: string[]): boolean {
  return offers.length === 0 || offers.every((offer) => offer === "none");
}

function matches(card: Built, filters: IgFilters, omit?: OmitField): boolean {
  if (omit !== "q" && filters.tokens.length) {
    for (const token of filters.tokens) {
      if (!card.search.includes(token)) return false;
    }
  }
  if (omit !== "format" && filters.format) {
    if (filters.format === "ugc") {
      if (!isUgc(card)) return false;
    } else if (card.type !== filters.format) {
      return false;
    }
  }
  if (omit !== "hook" && filters.hooks.length) {
    if (!card.tags?.hook || !filters.hooks.includes(card.tags.hook)) return false;
  }
  if (omit !== "angle" && filters.angles.length) {
    const angles = card.tags?.angles ?? [];
    if (!filters.angles.some((angle) => angles.includes(angle))) return false;
  }
  if (omit !== "offer" && filters.offers.length) {
    const offers = card.tags?.offer ?? [];
    const hit = filters.offers.some((offer) =>
      offer === "none" ? noOffer(offers) : offers.includes(offer)
    );
    if (!hit) return false;
  }
  if (omit !== "collection" && filters.collection && card.collection !== filters.collection) {
    return false;
  }
  if (omit !== "status" && filters.status && card.status !== filters.status) return false;
  if (omit !== "brand" && filters.brands.length) {
    const key = card.brand_key;
    const hit = filters.brands.some((value) => (value === "none" ? key == null : value === key));
    if (!hit) return false;
  }
  if (omit !== "product" && filters.products.length) {
    const names = card.products.map((product) => product.name.toLowerCase());
    if (!filters.products.some((name) => names.includes(name))) return false;
  }
  if (omit !== "account" && filters.accounts.length) {
    if (!card.account_type || card.account_type === "unknown") return false;
    if (!filters.accounts.includes(card.account_type)) return false;
  }
  if (omit !== "cta" && filters.ctas.length) {
    const types = card.cta.map((item) => item.type);
    if (!filters.ctas.some((type) => types.includes(type))) return false;
  }
  if (omit !== "code" && filters.code && card.discount_codes.length === 0) return false;
  return true;
}

function blankFacets(): IgFacets {
  const hook: Record<string, number> = {};
  const angle: Record<string, number> = {};
  const offer: Record<string, number> = {};
  const cta: Record<string, number> = {};
  for (const value of HOOKS) hook[value] = 0;
  for (const value of ANGLES) angle[value] = 0;
  for (const value of OFFERS) offer[value] = 0;
  for (const value of IG_CTA_TYPES) cta[value] = 0;
  return {
    hook,
    angle,
    offer,
    format: { image: 0, video: 0, carousel: 0, ugc: 0 },
    collection: {},
    brand: [],
    product: [],
    account: { brand: 0, creator: 0 },
    cta,
    code: 0,
  };
}

function topCounts(
  counts: Map<string, { count: number; labels: Map<string, number> }>,
  limit: number
): IgCountFacet[] {
  const rows: IgCountFacet[] = [];
  for (const [key, row] of counts) {
    const names = [...row.labels.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    rows.push({ key, label: names[0]?.[0] ?? key, count: row.count });
  }
  rows.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  return rows.slice(0, limit);
}

function bumpLabel(bucket: Map<string, { count: number; labels: Map<string, number> }>, key: string, label: string) {
  const current = bucket.get(key) ?? { count: 0, labels: new Map<string, number>() };
  current.count += 1;
  current.labels.set(label, (current.labels.get(label) ?? 0) + 1);
  bucket.set(key, current);
}

function publicCard(card: Built): IgCard {
  const { search, sortAt, ...rest } = card;
  void search;
  void sortAt;
  return rest;
}

/**
 * Queue items plus processed saves, minus hidden ids.
 * The list never includes transcript text. Search still sees it.
 * embed_url is for the on-demand preview sheet. Nothing here mounts an iframe.
 */
export function mergeIg(queue: IgQueueState, saves: IgSavesMap, filters: IgFilters = emptyIgFilters()): IgFeed {
  const hidden = new Set(queue.hidden);
  const byId = new Map<string, { queue?: IgQueueItem; save?: IgSaveRecord }>();
  for (const item of queue.items) {
    if (hidden.has(item.id)) continue;
    byId.set(item.id, { queue: item });
  }
  for (const [id, save] of Object.entries(saves.items)) {
    if (hidden.has(id)) continue;
    const current = byId.get(id);
    if (current) current.save = save;
    else byId.set(id, { save });
  }

  const cards: Built[] = [];
  for (const [id, row] of byId) {
    cards.push(buildCard(id, row.queue, row.save));
  }
  cards.sort((a, b) => b.sortAt - a.sortAt || a.id.localeCompare(b.id));

  const matched = cards.filter((card) => matches(card, filters));
  const facets = blankFacets();
  for (const card of cards.filter((card) => matches(card, filters, "hook"))) {
    if (card.tags?.hook) facets.hook[card.tags.hook] = (facets.hook[card.tags.hook] ?? 0) + 1;
  }
  for (const card of cards.filter((card) => matches(card, filters, "angle"))) {
    for (const angle of card.tags?.angles ?? []) {
      facets.angle[angle] = (facets.angle[angle] ?? 0) + 1;
    }
  }
  for (const card of cards.filter((card) => matches(card, filters, "offer"))) {
    const offers = card.tags?.offer ?? [];
    if (noOffer(offers)) facets.offer.none = (facets.offer.none ?? 0) + 1;
    const seen = new Set<string>();
    for (const offer of offers) {
      if (offer === "none" || seen.has(offer)) continue;
      seen.add(offer);
      facets.offer[offer] = (facets.offer[offer] ?? 0) + 1;
    }
  }
  for (const card of cards.filter((card) => matches(card, filters, "format"))) {
    if (card.type === "image" || card.type === "video" || card.type === "carousel") {
      facets.format[card.type] += 1;
    }
    if (isUgc(card)) facets.format.ugc += 1;
  }
  for (const card of cards.filter((card) => matches(card, filters, "collection"))) {
    if (!card.collection) continue;
    facets.collection[card.collection] = (facets.collection[card.collection] ?? 0) + 1;
  }

  const brandCounts = new Map<string, { count: number; labels: Map<string, number> }>();
  let noneBrand = 0;
  for (const card of cards.filter((card) => matches(card, filters, "brand"))) {
    if (!card.brand_key || !card.brand_label) {
      noneBrand += 1;
      continue;
    }
    bumpLabel(brandCounts, card.brand_key, card.brand_label);
  }
  facets.brand = [
    ...topCounts(brandCounts, 20),
    { key: "none", label: "No brand detected", count: noneBrand },
  ];

  const productCounts = new Map<string, { count: number; labels: Map<string, number> }>();
  for (const card of cards.filter((card) => matches(card, filters, "product"))) {
    const seen = new Set<string>();
    for (const product of card.products) {
      const key = product.name.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      bumpLabel(productCounts, key, product.name);
    }
  }
  facets.product = topCounts(productCounts, 15);

  for (const card of cards.filter((card) => matches(card, filters, "account"))) {
    if (card.account_type === "brand" || card.account_type === "creator") {
      facets.account[card.account_type] += 1;
    }
  }
  for (const card of cards.filter((card) => matches(card, filters, "cta"))) {
    const seen = new Set<string>();
    for (const item of card.cta) {
      if (seen.has(item.type)) continue;
      seen.add(item.type);
      facets.cta[item.type] = (facets.cta[item.type] ?? 0) + 1;
    }
  }
  facets.code = cards.filter((card) => matches(card, filters, "code") && card.discount_codes.length > 0).length;

  const collections = [...new Set(cards.map((card) => card.collection).filter((name): name is string => Boolean(name)))].sort(
    (a, b) => a.localeCompare(b)
  );

  return {
    items: matched.map(publicCard),
    total: matched.length,
    facets,
    collections,
    processing: matched.filter((card) => card.status === "processing").length,
  };
}
