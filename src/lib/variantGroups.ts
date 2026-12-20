import { readFileSync, statSync } from "fs";
import path from "path";

/**
 * Size variants of one Meta creative (1:1 / 4:5 / 9:16, or the same
 * poster published under several ad ids) collapse to one card.
 *
 * Merges stay inside one brand and a 72-hour start window:
 * - poster dHash complete-linkage distance ≤ 10, even when the copy differs
 * - or the same video file (byte length, duration, and a sample hash)
 * - known video durations within 1 second, so a short cut stays separate
 *
 * A missing poster hash never merges on the picture. A different picture
 * stays separate. The sidecar is `public/data/variant-groups.json`,
 * rewritten by `scripts/group-variants.ts`.
 */

export const VARIANT_GROUPS_FILE = "variant-groups.json";
export const DATE_WINDOW_MS = 72 * 60 * 60 * 1000;
export const HASH_MAX_DISTANCE = 10;
export const DURATION_TOLERANCE_MS = 1000;

export type GroupableAd = {
  brand_slug: string;
  ad_id: string;
  headline?: string | null;
  body?: string | null;
  link_url?: string | null;
  start_date?: string | null;
  has_video?: boolean;
};

export type CreativeFact = {
  hash: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** Same file: byte length, duration, and a hash of the leading bytes. */
  videoKey?: string | null;
};

export type VariantMember = {
  ad_id: string;
  width: number | null;
  height: number | null;
  label: string;
};

export type VariantGroup = {
  id: string;
  brand_slug: string;
  representative_id: string;
  members: VariantMember[];
};

export type VariantGroupsFile = {
  version: 1;
  generated_at: string;
  method: string;
  groups: VariantGroup[];
};

export const VARIANT_GROUP_METHOD =
  "Same brand, start dates within 72h, poster dHash complete-linkage ≤ 10 or identical video bytes, video duration within 1s. Copy can differ. Missing poster hashes are not merged unless the video file matches.";

export type VariantIndex = {
  byAd: Map<string, VariantGroup>;
};

export type VariantView = {
  variant_group: string;
  variant_count: number;
  variants: VariantMember[];
};

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "mc_eid",
  "igshid",
  "si",
]);

export function adKey(brandSlug: string, adId: string): string {
  return `${brandSlug}:${adId}`;
}

export function normalizeCopy(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Host + path + non-tracking query. http/https and a leading www do not differ. */
export function normalizeLink(value: string | null | undefined): string {
  if (!value) return "";
  const raw = value.trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
        url.searchParams.delete(key);
      }
    }
    url.searchParams.sort();
    const host = url.hostname.replace(/^www\./, "").toLowerCase();
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const query = url.searchParams.toString();
    return `${host}${pathname}${query ? `?${query}` : ""}`;
  } catch {
    return raw.toLowerCase();
  }
}

export function creativeCopyKey(ad: GroupableAd): string {
  return [
    ad.brand_slug,
    normalizeCopy(ad.body),
    normalizeCopy(ad.headline),
    normalizeLink(ad.link_url),
  ].join("\n");
}

export function hammingHex(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return 64;
  let bits = 0;
  const left = BigInt(`0x${a}`);
  const right = BigInt(`0x${b}`);
  const one = BigInt(1);
  const zero = BigInt(0);
  let xor = left ^ right;
  while (xor > zero) {
    bits += Number(xor & one);
    xor >>= one;
  }
  return bits;
}

/** 64-bit difference hash from an RGBA bitmap. */
export function dHashFromRgba(
  data: Uint8Array,
  width: number,
  height: number
): string | null {
  if (width < 2 || height < 2 || data.length < width * height * 4) return null;
  const tw = 9;
  const th = 8;
  const gray = new Uint8Array(tw * th);
  for (let y = 0; y < th; y += 1) {
    const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / th));
    for (let x = 0; x < tw; x += 1) {
      const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / tw));
      const i = (sy * width + sx) * 4;
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      gray[y * tw + x] = Math.round((r * 299 + g * 587 + b * 114) / 1000);
    }
  }
  const one = BigInt(1);
  let bits = BigInt(0);
  let n = BigInt(0);
  for (let y = 0; y < th; y += 1) {
    for (let x = 0; x < tw - 1; x += 1) {
      if ((gray[y * tw + x] ?? 0) > (gray[y * tw + x + 1] ?? 0)) bits |= one << n;
      n += one;
    }
  }
  return bits.toString(16).padStart(16, "0");
}

export function aspectLabel(width: number | null, height: number | null): string {
  if (!width || !height || width < 2 || height < 2) return "size";
  const ratio = width / height;
  const near = (target: number, tolerance: number) => Math.abs(ratio - target) <= tolerance;
  if (near(1, 0.06)) return "1:1";
  if (near(0.8, 0.06)) return "4:5";
  if (near(9 / 16, 0.06)) return "9:16";
  if (near(4 / 3, 0.06)) return "4:3";
  if (near(3 / 4, 0.06)) return "3:4";
  if (near(16 / 9, 0.08)) return "16:9";
  return "size";
}

function readU32(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] ?? 0) << 24) |
    ((buf[offset + 1] ?? 0) << 16) |
    ((buf[offset + 2] ?? 0) << 8) |
    (buf[offset + 3] ?? 0)
  ) >>> 0;
}

function readU64(buf: Uint8Array, offset: number): bigint {
  let value = BigInt(0);
  const eight = BigInt(8);
  for (let i = 0; i < 8; i += 1) value = (value << eight) | BigInt(buf[offset + i] ?? 0);
  return value;
}

/** Duration from an mvhd box, or null when this slice does not contain one. */
export function parseMp4DurationMs(buf: Uint8Array): number | null {
  for (let i = 4; i + 24 < buf.length; i += 1) {
    if (
      buf[i] !== 0x6d ||
      buf[i + 1] !== 0x76 ||
      buf[i + 2] !== 0x68 ||
      buf[i + 3] !== 0x64
    ) {
      continue;
    }
    const size = readU32(buf, i - 4);
    if (size < 32 || size > 256) continue;
    const version = buf[i + 4] ?? 0;
    if (version === 0) {
      const timescale = readU32(buf, i + 16);
      const duration = readU32(buf, i + 20);
      if (timescale > 0 && duration > 0) return Math.round((duration * 1000) / timescale);
    } else if (version === 1 && i + 36 < buf.length) {
      const timescale = readU32(buf, i + 24);
      const duration = readU64(buf, i + 28);
      if (timescale > 0 && duration > BigInt(0)) {
        return Number((duration * BigInt(1000)) / BigInt(timescale));
      }
    }
  }
  return null;
}

function factKey(ad: GroupableAd): string {
  return adKey(ad.brand_slug, ad.ad_id);
}

function startTime(ad: GroupableAd): number | null {
  if (!ad.start_date) return null;
  const t = Date.parse(ad.start_date);
  return Number.isFinite(t) ? t : null;
}

function clusterByDate(ads: GroupableAd[], windowMs: number): GroupableAd[][] {
  const sorted = ads.slice().sort((a, b) => {
    const ta = startTime(a);
    const tb = startTime(b);
    if (ta == null && tb == null) return a.ad_id.localeCompare(b.ad_id);
    if (ta == null) return 1;
    if (tb == null) return -1;
    if (ta !== tb) return ta - tb;
    return a.ad_id.localeCompare(b.ad_id);
  });
  const clusters: GroupableAd[][] = [];
  for (const ad of sorted) {
    const t = startTime(ad);
    const last = clusters[clusters.length - 1];
    const anchor = last ? startTime(last[0]!) : null;
    if (
      last &&
      t != null &&
      anchor != null &&
      t - anchor <= windowMs &&
      t >= anchor
    ) {
      last.push(ad);
    } else {
      clusters.push([ad]);
    }
  }
  return clusters;
}

function clusterComplete<T>(
  items: T[],
  distance: (a: T, b: T) => number,
  maxDistance: number,
  label: (item: T) => string
): T[][] {
  let clusters = items.map((item) => [item]);
  const idOf = (cluster: T[]) =>
    cluster
      .map((item) => label(item))
      .sort()
      .join("\0");

  while (clusters.length > 1) {
    let best = Infinity;
    let bestKey = "";
    let bi = -1;
    let bj = -1;
    for (let i = 0; i < clusters.length; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        let max = 0;
        const left = clusters[i]!;
        const right = clusters[j]!;
        for (const a of left) {
          for (const b of right) {
            const d = distance(a, b);
            if (d > max) max = d;
          }
        }
        const key = [idOf(left), idOf(right)].sort().join("|");
        if (max < best || (max === best && key < bestKey)) {
          best = max;
          bestKey = key;
          bi = i;
          bj = j;
        }
      }
    }
    if (best > maxDistance || bi < 0 || bj < 0) break;
    const merged = [...clusters[bi]!, ...clusters[bj]!];
    clusters = clusters.filter((_, index) => index !== bi && index !== bj);
    clusters.push(merged);
  }
  return clusters;
}

function withinDateWindow(a: GroupableAd, b: GroupableAd): boolean {
  const ta = startTime(a);
  const tb = startTime(b);
  if (ta == null || tb == null) return false;
  return Math.abs(ta - tb) <= DATE_WINDOW_MS;
}

function hashClusters(
  ads: GroupableAd[],
  facts: Map<string, CreativeFact>
): GroupableAd[][] {
  const hashed: GroupableAd[] = [];
  for (const ad of ads) {
    if (facts.get(factKey(ad))?.hash) hashed.push(ad);
  }
  if (hashed.length < 2) return [];
  return clusterComplete(
    hashed,
    (a, b) => {
      if (!withinDateWindow(a, b)) return 64;
      const ha = facts.get(factKey(a))?.hash ?? "";
      const hb = facts.get(factKey(b))?.hash ?? "";
      return hammingHex(ha, hb);
    },
    HASH_MAX_DISTANCE,
    (ad) => ad.ad_id
  ).filter((cluster) => cluster.length > 1);
}

function splitByDuration(
  ads: GroupableAd[],
  facts: Map<string, CreativeFact>
): GroupableAd[][] {
  if (ads.length < 2) return [ads];
  const known = ads.filter((ad) => facts.get(factKey(ad))?.durationMs != null);
  const unknown = ads.filter((ad) => facts.get(factKey(ad))?.durationMs == null);
  if (known.length === 0) return [ads];
  const clusters = clusterComplete(
    known,
    (a, b) => {
      const da = facts.get(factKey(a))?.durationMs ?? 0;
      const db = facts.get(factKey(b))?.durationMs ?? 0;
      return Math.abs(da - db);
    },
    DURATION_TOLERANCE_MS,
    (ad) => ad.ad_id
  );
  if (clusters.length === 1) return [[...known, ...unknown]];
  return [...clusters, ...unknown.map((ad) => [ad])];
}

function verticalVideoRank(ad: GroupableAd, fact: CreativeFact | undefined): number {
  if (!ad.has_video) return 0;
  const label = aspectLabel(fact?.width ?? null, fact?.height ?? null);
  if (label === "4:5") return 2;
  if (label === "9:16") return 1;
  return 0;
}

function pixels(fact: CreativeFact | undefined): number {
  const w = fact?.width ?? 0;
  const h = fact?.height ?? 0;
  if (w < 2 || h < 2) return 0;
  return w * h;
}

/** 4:5 or 9:16 video, else the highest-resolution creative, else the newest. */
export function compareRepresentative(
  a: GroupableAd,
  b: GroupableAd,
  facts: Map<string, CreativeFact>
): number {
  const fa = facts.get(factKey(a));
  const fb = facts.get(factKey(b));
  const ra = verticalVideoRank(a, fa);
  const rb = verticalVideoRank(b, fb);
  if (ra !== rb) return rb - ra;
  const pa = pixels(fa);
  const pb = pixels(fb);
  if (pa !== pb) return pb - pa;
  const ta = startTime(a) ?? 0;
  const tb = startTime(b) ?? 0;
  if (ta !== tb) return tb - ta;
  return a.ad_id.localeCompare(b.ad_id);
}

function orderMembers(
  ads: GroupableAd[],
  facts: Map<string, CreativeFact>
): GroupableAd[] {
  return ads.slice().sort((a, b) => compareRepresentative(a, b, facts));
}

function toMember(ad: GroupableAd, facts: Map<string, CreativeFact>): VariantMember {
  const fact = facts.get(factKey(ad));
  const width = fact?.width ?? null;
  const height = fact?.height ?? null;
  return { ad_id: ad.ad_id, width, height, label: aspectLabel(width, height) };
}

/** Ads that share copy, URL, and a 72h start window. */
export function adsSharingCopy(ads: GroupableAd[]): GroupableAd[] {
  const byCopy = new Map<string, GroupableAd[]>();
  for (const ad of ads) {
    const list = byCopy.get(creativeCopyKey(ad));
    if (list) list.push(ad);
    else byCopy.set(creativeCopyKey(ad), [ad]);
  }
  const out: GroupableAd[] = [];
  for (const list of byCopy.values()) {
    for (const dated of clusterByDate(list, DATE_WINDOW_MS)) {
      if (dated.length > 1) out.push(...dated);
    }
  }
  return out;
}

function videoClusters(
  ads: GroupableAd[],
  facts: Map<string, CreativeFact>
): GroupableAd[][] {
  const keyed = ads.filter((ad) => facts.get(factKey(ad))?.videoKey);
  if (keyed.length < 2) return [];
  return clusterComplete(
    keyed,
    (a, b) => {
      if (!withinDateWindow(a, b)) return 64;
      const ka = facts.get(factKey(a))?.videoKey;
      const kb = facts.get(factKey(b))?.videoKey;
      return ka && ka === kb ? 0 : 64;
    },
    0,
    (ad) => ad.ad_id
  ).filter((cluster) => cluster.length > 1);
}

/** Overlapping poster and video matches become one creative. */
function unionClusters(pieces: GroupableAd[][]): GroupableAd[][] {
  const parent = new Map<string, string>();
  const ads = new Map<string, GroupableAd>();
  function find(id: string): string {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    let cursor = id;
    while (cursor !== root) {
      const next = parent.get(cursor) ?? root;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  }
  function join(a: string, b: string) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }
  for (const piece of pieces) {
    for (const ad of piece) {
      ads.set(ad.ad_id, ad);
      if (!parent.has(ad.ad_id)) parent.set(ad.ad_id, ad.ad_id);
    }
    const first = piece[0];
    if (!first) continue;
    for (const ad of piece.slice(1)) join(first.ad_id, ad.ad_id);
  }
  const buckets = new Map<string, GroupableAd[]>();
  for (const id of parent.keys()) {
    const root = find(id);
    const ad = ads.get(id);
    if (!ad) continue;
    const list = buckets.get(root);
    if (list) list.push(ad);
    else buckets.set(root, [ad]);
  }
  return [...buckets.values()];
}

function pushGroup(
  groups: VariantGroup[],
  cluster: GroupableAd[],
  facts: Map<string, CreativeFact>
) {
  if (cluster.length < 2) return;
  const ordered = orderMembers(cluster, facts);
  const representative = ordered[0]!;
  const members = ordered.map((ad) => toMember(ad, facts));
  const smallest = cluster.map((ad) => ad.ad_id).sort()[0]!;
  groups.push({
    id: `${representative.brand_slug}:${smallest}`,
    brand_slug: representative.brand_slug,
    representative_id: representative.ad_id,
    members,
  });
}

/**
 * Multi-member groups only. Singletons are omitted so a new capture
 * that is not listed stays its own card.
 */
export function groupCreatives(
  ads: GroupableAd[],
  facts: Map<string, CreativeFact>
): VariantGroup[] {
  const byBrand = new Map<string, GroupableAd[]>();
  for (const ad of ads) {
    const list = byBrand.get(ad.brand_slug);
    if (list) list.push(ad);
    else byBrand.set(ad.brand_slug, [ad]);
  }

  const groups: VariantGroup[] = [];
  for (const list of byBrand.values()) {
    const pieces: GroupableAd[][] = [];
    for (const hashed of hashClusters(list, facts)) {
      for (const cluster of splitByDuration(hashed, facts)) {
        if (cluster.length > 1) pieces.push(cluster);
      }
    }
    for (const cluster of videoClusters(list, facts)) pieces.push(cluster);
    for (const cluster of unionClusters(pieces)) pushGroup(groups, cluster, facts);
  }

  groups.sort((a, b) => a.id.localeCompare(b.id));
  return groups;
}

/**
 * A republish keeps groups whose posters or videos are gone, and folds
 * them into any fresh match that shares a member. Dimensions already
 * measured win over a later miss.
 */
export function uniteVariantGroups(
  fresh: VariantGroup[],
  previous: VariantGroup[],
  ads: GroupableAd[],
  facts: Map<string, CreativeFact>
): VariantGroup[] {
  const catalog = new Map(ads.map((ad) => [adKey(ad.brand_slug, ad.ad_id), ad]));
  const seeded = new Map(facts);
  for (const group of [...previous, ...fresh]) {
    for (const member of group.members) {
      const key = adKey(group.brand_slug, member.ad_id);
      if (!catalog.has(key)) continue;
      const current = seeded.get(key);
      if (current?.width && current.height) continue;
      seeded.set(key, {
        hash: current?.hash ?? null,
        width: member.width,
        height: member.height,
        durationMs: current?.durationMs ?? null,
        videoKey: current?.videoKey ?? null,
      });
    }
  }

  const parent = new Map<string, string>();
  function find(id: string): string {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    let cursor = id;
    while (cursor !== root) {
      const next = parent.get(cursor) ?? root;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  }
  function join(a: string, b: string) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }
  function absorb(group: VariantGroup) {
    const ids = group.members
      .map((member) => member.ad_id)
      .filter((id) => catalog.has(adKey(group.brand_slug, id)));
    for (const id of ids) {
      const key = adKey(group.brand_slug, id);
      if (!parent.has(key)) parent.set(key, key);
    }
    const first = ids[0];
    if (!first) return;
    for (const id of ids.slice(1)) join(adKey(group.brand_slug, first), adKey(group.brand_slug, id));
  }
  for (const group of previous) absorb(group);
  for (const group of fresh) absorb(group);

  const buckets = new Map<string, GroupableAd[]>();
  for (const key of parent.keys()) {
    const ad = catalog.get(key);
    if (!ad) continue;
    const root = find(key);
    const list = buckets.get(root);
    if (list) list.push(ad);
    else buckets.set(root, [ad]);
  }

  const groups: VariantGroup[] = [];
  for (const cluster of buckets.values()) pushGroup(groups, cluster, seeded);
  groups.sort((a, b) => a.id.localeCompare(b.id));
  return groups;
}

export function emptyIndex(): VariantIndex {
  return { byAd: new Map() };
}

export function indexGroups(groups: VariantGroup[]): VariantIndex {
  const byAd = new Map<string, VariantGroup>();
  for (const group of groups) {
    for (const member of group.members) {
      byAd.set(adKey(group.brand_slug, member.ad_id), group);
    }
  }
  return { byAd };
}

export function parseVariantGroups(raw: string): VariantGroup[] | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const groups = (data as { groups?: unknown }).groups;
  if (!Array.isArray(groups)) return null;
  const out: VariantGroup[] = [];
  for (const item of groups) {
    if (!item || typeof item !== "object") continue;
    const row = item as {
      id?: unknown;
      brand_slug?: unknown;
      representative_id?: unknown;
      members?: unknown;
    };
    if (typeof row.id !== "string" || typeof row.brand_slug !== "string") continue;
    if (typeof row.representative_id !== "string" || !Array.isArray(row.members)) continue;
    const members: VariantMember[] = [];
    for (const member of row.members) {
      if (!member || typeof member !== "object") continue;
      const adId = (member as { ad_id?: unknown }).ad_id;
      if (typeof adId !== "string" || !adId) continue;
      const width = (member as { width?: unknown }).width;
      const height = (member as { height?: unknown }).height;
      const label = (member as { label?: unknown }).label;
      members.push({
        ad_id: adId,
        width: typeof width === "number" ? width : null,
        height: typeof height === "number" ? height : null,
        label: typeof label === "string" && label ? label : "size",
      });
    }
    if (members.length < 2) continue;
    const representative = members.some((member) => member.ad_id === row.representative_id)
      ? row.representative_id
      : members[0]!.ad_id;
    out.push({
      id: row.id,
      brand_slug: row.brand_slug,
      representative_id: representative,
      members,
    });
  }
  return out;
}

let cachedIndex: VariantIndex | null = null;
let cachedMtime = -1;

export function resetVariantIndexForTests(): void {
  cachedIndex = null;
  cachedMtime = -1;
}

export function readVariantIndex(): VariantIndex {
  const file = path.join(process.cwd(), "public", "data", VARIANT_GROUPS_FILE);
  try {
    const mtime = statSync(file).mtimeMs;
    if (cachedIndex && cachedMtime === mtime) return cachedIndex;
    const groups = parseVariantGroups(readFileSync(file, "utf8"));
    cachedIndex = groups ? indexGroups(groups) : emptyIndex();
    cachedMtime = mtime;
    return cachedIndex;
  } catch {
    return emptyIndex();
  }
}

export function groupFor(
  index: VariantIndex,
  brandSlug: string,
  adId: string
): VariantGroup | null {
  return index.byAd.get(adKey(brandSlug, adId)) ?? null;
}

export function siblingIds(
  index: VariantIndex,
  brandSlug: string,
  adId: string
): string[] {
  const group = groupFor(index, brandSlug, adId);
  if (!group) return [adId];
  const ids = group.members.map((member) => member.ad_id);
  if (!ids.includes(adId)) ids.push(adId);
  return ids;
}

export function coverKeys(
  index: VariantIndex,
  brandSlug: string,
  adId: string
): string[] {
  return siblingIds(index, brandSlug, adId).map((id) => adKey(brandSlug, id));
}

function disambiguate(members: VariantMember[]): VariantMember[] {
  const tally = new Map<string, number>();
  for (const member of members) tally.set(member.label, (tally.get(member.label) ?? 0) + 1);
  const seen = new Map<string, number>();
  return members.map((member) => {
    if ((tally.get(member.label) ?? 0) < 2) return member;
    const n = (seen.get(member.label) ?? 0) + 1;
    seen.set(member.label, n);
    return { ...member, label: `${member.label} ${n}` };
  });
}

export function displayId(
  index: VariantIndex,
  brandSlug: string,
  adId: string,
  living: Set<string> | null
): string | null {
  const group = groupFor(index, brandSlug, adId);
  const order = group
    ? [
        group.representative_id,
        ...group.members
          .map((member) => member.ad_id)
          .filter((id) => id !== group.representative_id),
      ]
    : [adId];
  for (const id of order) {
    if (!living || living.has(adKey(brandSlug, id))) return id;
  }
  return null;
}

export function collapseRefs<T extends { brand_slug: string; ad_id: string }>(
  items: T[],
  index: VariantIndex,
  at: (item: T) => string,
  living: Set<string> | null = null
): T[] {
  const best = new Map<string, { item: T; at: string }>();
  for (const item of items) {
    const adId = displayId(index, item.brand_slug, item.ad_id, living);
    if (!adId) continue;
    const key = adKey(item.brand_slug, adId);
    const stamp = at(item);
    const prev = best.get(key);
    if (!prev || stamp < prev.at) best.set(key, { item: { ...item, ad_id: adId }, at: stamp });
  }
  return [...best.values()].map((entry) => entry.item);
}

function groupIdentity(index: VariantIndex, ad: GroupableAd): string {
  return groupFor(index, ad.brand_slug, ad.ad_id)?.id ?? adKey(ad.brand_slug, ad.ad_id);
}

export function annotateVariant<T extends GroupableAd>(
  ad: T,
  index: VariantIndex,
  livingIds: Set<string>
): T & VariantView {
  const group = groupFor(index, ad.brand_slug, ad.ad_id);
  const members = (group?.members ?? [
    { ad_id: ad.ad_id, width: null, height: null, label: "size" },
  ]).filter((member) => livingIds.has(adKey(ad.brand_slug, member.ad_id)));
  const variants = disambiguate(
    members.length > 0
      ? members
      : [{ ad_id: ad.ad_id, width: null, height: null, label: "size" }]
  );
  return {
    ...ad,
    variant_group: group?.id ?? adKey(ad.brand_slug, ad.ad_id),
    variant_count: variants.length,
    variants,
  };
}

/**
 * One card per creative. `downKeys` are `brand:ad_id` rows already downvoted.
 * Any downvoted member pulls the whole group out of the feed.
 */
export function splitFeed<T extends GroupableAd>(
  ads: T[],
  index: VariantIndex,
  downKeys: Set<string>
): { feed: Array<T & VariantView>; downvoted: Array<T & VariantView> } {
  const livingIds = new Set(ads.map((ad) => adKey(ad.brand_slug, ad.ad_id)));
  const downGroups = new Set<string>();
  for (const ad of ads) {
    if (downKeys.has(adKey(ad.brand_slug, ad.ad_id))) downGroups.add(groupIdentity(index, ad));
  }
  const feedAds: T[] = [];
  const downAds: T[] = [];
  for (const ad of ads) {
    if (downGroups.has(groupIdentity(index, ad))) downAds.push(ad);
    else feedAds.push(ad);
  }

  function collapse(list: T[]): Array<T & VariantView> {
    const buckets = new Map<string, T[]>();
    for (const ad of list) {
      const id = groupIdentity(index, ad);
      const bucket = buckets.get(id);
      if (bucket) bucket.push(ad);
      else buckets.set(id, [ad]);
    }
    const out: Array<T & VariantView> = [];
    for (const bucket of buckets.values()) {
      const group = groupFor(index, bucket[0]!.brand_slug, bucket[0]!.ad_id);
      const byId = new Map(bucket.map((ad) => [ad.ad_id, ad]));
      const ordered = group
        ? [
            group.representative_id,
            ...group.members
              .map((member) => member.ad_id)
              .filter((id) => id !== group.representative_id),
          ]
        : bucket.map((ad) => ad.ad_id);
      const rep = ordered.map((id) => byId.get(id)).find((ad): ad is T => Boolean(ad)) ?? bucket[0]!;
      out.push(annotateVariant(rep, index, livingIds));
    }
    return out;
  }

  return { feed: collapse(feedAds), downvoted: collapse(downAds) };
}

export function expandLikeOps<T extends { brand_slug: string; ad_id: string }>(
  ops: T[],
  index: VariantIndex
): T[] {
  const out: T[] = [];
  for (const op of ops) {
    for (const adId of siblingIds(index, op.brand_slug, op.ad_id)) {
      out.push({ ...op, ad_id: adId });
    }
  }
  return out;
}
