import { isSafeAdKey, removedKey } from "./removals";

/**
 * Liked creatives, synced across devices.
 * Private R2 object. The phone also keeps a local cache.
 */
export const LIKED_BLOB_PATH = "_viewer/liked.json";
export const LIKED_BACKUP_PATH = "_viewer/liked.backup.json";

const FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_PAST_SKEW_MS = 30 * 24 * 60 * 60 * 1000;

export const LIKED_NOTE =
  "Creatives upvoted in the Ad Archive viewer. Synced across signed-in devices. A phone keeps a local cache and an outbox so a vote still lands if this file is briefly unreachable.";

export type LikeSource = "primary" | "backup" | "missing" | "corrupt";

export type LikedAd = {
  brand_slug: string;
  ad_id: string;
  liked_at: string;
};

export type LikedFile = {
  version: 1;
  note: string;
  liked: LikedAd[];
};

export type LikeAction = "like" | "unlike";

export type LikeOp = {
  action: LikeAction;
  brand_slug: string;
  ad_id: string;
  liked_at?: string;
};

export function canonicalLikedAt(
  input: unknown,
  nowMs: number = Date.now()
): string {
  const fallback = new Date(nowMs).toISOString();
  if (typeof input !== "string") return fallback;
  const t = Date.parse(input);
  if (!Number.isFinite(t)) return fallback;
  const skew = nowMs - t;
  if (skew < -FUTURE_SKEW_MS || skew > MAX_PAST_SKEW_MS) return fallback;
  return new Date(t).toISOString();
}

/** null when the document is not valid JSON of the expected shape. */
export function parseLikedFile(raw: string): LikedAd[] | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const rows = (data as { liked?: unknown }).liked;
  if (!Array.isArray(rows)) return null;

  const seen = new Set<string>();
  const out: LikedAd[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const brand = (item as { brand_slug?: unknown }).brand_slug;
    const adId = (item as { ad_id?: unknown }).ad_id;
    const at = (item as { liked_at?: unknown }).liked_at;
    if (typeof brand !== "string" || typeof adId !== "string") continue;
    if (!isSafeAdKey(brand, adId)) continue;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    const key = removedKey(brand, adId);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      brand_slug: brand,
      ad_id: adId,
      liked_at: new Date(at).toISOString(),
    });
  }
  return out;
}

export function serializeLikedFile(liked: LikedAd[]): string {
  const file: LikedFile = {
    version: 1,
    note: LIKED_NOTE,
    liked,
  };
  return JSON.stringify(file);
}

function sortLiked(items: LikedAd[]): LikedAd[] {
  return items.slice().sort((a, b) => {
    const byTime = b.liked_at.localeCompare(a.liked_at);
    if (byTime !== 0) return byTime;
    return removedKey(a.brand_slug, a.ad_id).localeCompare(
      removedKey(b.brand_slug, b.ad_id)
    );
  });
}

/**
 * Apply a batch of like / unlike ops.
 * A repeat like keeps the original `liked_at`.
 * The last op for a key wins when the caller has not coalesced yet.
 */
export function applyLikeOps(
  existing: LikedAd[],
  ops: LikeOp[],
  nowMs: number = Date.now()
): { liked: LikedAd[]; changed: boolean } {
  const map = new Map(
    existing.map((item) => [removedKey(item.brand_slug, item.ad_id), item])
  );
  let changed = false;
  for (const op of ops) {
    if (!isSafeAdKey(op.brand_slug, op.ad_id)) continue;
    const key = removedKey(op.brand_slug, op.ad_id);
    if (op.action === "unlike") {
      if (map.delete(key)) changed = true;
      continue;
    }
    if (map.has(key)) continue;
    map.set(key, {
      brand_slug: op.brand_slug,
      ad_id: op.ad_id,
      liked_at: canonicalLikedAt(op.liked_at, nowMs),
    });
    changed = true;
  }
  return { liked: sortLiked([...map.values()]), changed };
}

/** Last op per ad wins. A like after an unlike in the same batch is a like. */
export function coalesceLikeOps(ops: LikeOp[]): LikeOp[] {
  const map = new Map<string, LikeOp>();
  for (const op of ops) {
    if (op.action !== "like" && op.action !== "unlike") continue;
    if (!isSafeAdKey(op.brand_slug, op.ad_id)) continue;
    const key = removedKey(op.brand_slug, op.ad_id);
    const prev = map.get(key);
    if (!prev || op.action === "unlike" || prev.action === "unlike") {
      map.set(key, op);
      continue;
    }
    const prevAt = Date.parse(prev.liked_at ?? "");
    const nextAt = Date.parse(op.liked_at ?? "");
    map.set(
      key,
      Number.isFinite(prevAt) && (!Number.isFinite(nextAt) || prevAt <= nextAt)
        ? prev
        : op
    );
  }
  return [...map.values()];
}

export type LikeRef = {
  brand_slug: string;
  ad_id: string;
  liked_at?: string;
};

/**
 * First sync unions this device's local upvotes into the server list.
 * Later syncs trust the server, then replay the outbox on top.
 */
export function planLikeSync(input: {
  server: LikedAd[];
  localUps: LikeRef[];
  outbox: LikeOp[];
  merged: boolean;
}): { ops: LikeOp[]; liked: LikedAd[] } {
  const serverKeys = new Set(
    input.server.map((item) => removedKey(item.brand_slug, item.ad_id))
  );
  const ops: LikeOp[] = [];
  if (!input.merged) {
    for (const local of input.localUps) {
      if (!isSafeAdKey(local.brand_slug, local.ad_id)) continue;
      if (serverKeys.has(removedKey(local.brand_slug, local.ad_id))) continue;
      ops.push({
        action: "like",
        brand_slug: local.brand_slug,
        ad_id: local.ad_id,
        liked_at: local.liked_at,
      });
    }
  }
  ops.push(...input.outbox);
  const coalesced = coalesceLikeOps(ops);
  return {
    ops: coalesced,
    liked: applyLikeOps(input.server, coalesced).liked,
  };
}
