import {
  planLikeSync,
  type LikedAd,
  type LikeOp,
  type LikeSource,
} from "./likes";
import { isSafeAdKey, removedKey } from "./removals";
import { VIEWER_FETCH_TIMEOUT_MS } from "./viewerFetch";
import { readVotes, voteKey, writeVotes, type VotesMap } from "./votes";

export const LIKE_OUTBOX_KEY = "ad-archive-like-outbox";
export const LIKE_MERGED_KEY = "ad-archive-likes-merged";
export const LIKES_EVENT = "ad-archive-likes";

const DEBOUNCE_MS = 2500;
const MAX_WAIT_MS = 8000;

type StoredOp = LikeOp & { id: string };

export type LikeSnapshot = {
  ready: boolean;
  likes: LikedAd[];
  syncing: boolean;
  error: string | null;
};

const state: LikeSnapshot = {
  ready: false,
  likes: [],
  syncing: false,
  error: null,
};

let booted = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let firstQueuedAt = 0;
let retryMs = 5000;
let inflight: Promise<void> | null = null;

function publish() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(LIKES_EVENT));
}

export function getLikeSnapshot(): LikeSnapshot {
  return state;
}

function readOutbox(): StoredOp[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(LIKE_OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: StoredOp[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const action = (item as { action?: unknown }).action;
      const brand = (item as { brand_slug?: unknown }).brand_slug;
      const adId = (item as { ad_id?: unknown }).ad_id;
      const id = (item as { id?: unknown }).id;
      const likedAt = (item as { liked_at?: unknown }).liked_at;
      if (action !== "like" && action !== "unlike") continue;
      if (typeof brand !== "string" || typeof adId !== "string") continue;
      if (!isSafeAdKey(brand, adId)) continue;
      if (typeof id !== "string") continue;
      out.push({
        id,
        action,
        brand_slug: brand,
        ad_id: adId,
        liked_at: typeof likedAt === "string" ? likedAt : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function writeOutbox(ops: StoredOp[]) {
  if (typeof window === "undefined") return;
  try {
    if (ops.length === 0) localStorage.removeItem(LIKE_OUTBOX_KEY);
    else localStorage.setItem(LIKE_OUTBOX_KEY, JSON.stringify(ops));
  } catch {
    /* private mode / quota */
  }
}

function localUps(): { brand_slug: string; ad_id: string }[] {
  const votes = readVotes();
  const out: { brand_slug: string; ad_id: string }[] = [];
  for (const [key, value] of Object.entries(votes)) {
    if (value !== "up") continue;
    const split = key.indexOf(":");
    if (split <= 0) continue;
    const brand_slug = key.slice(0, split);
    const ad_id = key.slice(split + 1);
    if (!isSafeAdKey(brand_slug, ad_id)) continue;
    out.push({ brand_slug, ad_id });
  }
  return out;
}

function writeLocal(likes: LikedAd[]) {
  const next: VotesMap = {};
  for (const item of likes) {
    next[voteKey(item.brand_slug, item.ad_id)] = "up";
  }
  writeVotes(next);
}

function opId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function enqueue(op: LikeOp) {
  const key = removedKey(op.brand_slug, op.ad_id);
  const rest = readOutbox().filter(
    (item) => removedKey(item.brand_slug, item.ad_id) !== key
  );
  rest.push({ ...op, id: opId() });
  writeOutbox(rest);
  scheduleFlush();
}

function scheduleFlush() {
  if (typeof window === "undefined") return;
  const now = Date.now();
  if (!firstQueuedAt) firstQueuedAt = now;
  const elapsed = now - firstQueuedAt;
  const wait = elapsed >= MAX_WAIT_MS ? 0 : Math.min(DEBOUNCE_MS, MAX_WAIT_MS - elapsed);
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    firstQueuedAt = 0;
    void flush();
  }, wait);
}

async function flush(keepalive = false): Promise<void> {
  if (typeof window === "undefined") return;
  if (inflight) {
    await inflight;
    if (readOutbox().length > 0) return flush(keepalive);
    return;
  }
  const snapshot = readOutbox();
  if (snapshot.length === 0) return;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  firstQueuedAt = 0;
  state.syncing = true;
  publish();
  const ops = snapshot.map(({ action, brand_slug, ad_id, liked_at }) => ({
    action,
    brand_slug,
    ad_id,
    liked_at,
  }));
  const sentIds = new Set(snapshot.map((item) => item.id));
  inflight = (async () => {
    try {
      const res = await fetch("/api/ads/liked", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ops }),
        credentials: "same-origin",
        keepalive,
      });
      if (res.status === 401) {
        state.error = "Sign in again to sync likes.";
        window.location.assign("/login?from=/");
        return;
      }
      if (!res.ok) {
        state.error = "Likes saved on this phone. Sync will retry.";
        scheduleRetry();
        return;
      }
      const data = (await res.json()) as { liked?: LikedAd[] };
      const remaining = readOutbox().filter((item) => !sentIds.has(item.id));
      writeOutbox(remaining);
      if (Array.isArray(data.liked) && remaining.length === 0) {
        state.likes = data.liked;
        writeLocal(data.liked);
      }
      state.error = null;
      retryMs = 5000;
      try {
        localStorage.setItem(LIKE_MERGED_KEY, "1");
      } catch {
        /* ignore */
      }
      if (remaining.length > 0) scheduleFlush();
    } catch {
      state.error = "Likes saved on this phone. Sync will retry.";
      scheduleRetry();
    } finally {
      state.syncing = false;
      publish();
    }
  })();
  try {
    await inflight;
  } finally {
    inflight = null;
  }
}

function scheduleRetry() {
  if (typeof window === "undefined") return;
  if (retryTimer) clearTimeout(retryTimer);
  const wait = retryMs;
  retryMs = Math.min(60_000, retryMs * 3);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flush();
  }, wait);
}

function onHide() {
  if (document.visibilityState === "hidden") void flush(true);
}

export function bootLikes(): void {
  if (booted || typeof window === "undefined") return;
  booted = true;
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onHide);
  void reconcile();
}

async function reconcile() {
  const merged = localStorage.getItem(LIKE_MERGED_KEY) === "1";
  const ups = localUps();
  const outbox = readOutbox();
  let server: LikedAd[] = [];
  let source: LikeSource = "missing";
  let online = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), VIEWER_FETCH_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch("/api/ads/liked", {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) {
      window.location.assign("/login?from=/");
      return;
    }
    if (res.ok) {
      const data = (await res.json()) as {
        liked?: LikedAd[];
        source?: LikeSource;
      };
      server = Array.isArray(data.liked) ? data.liked : [];
      source = data.source ?? "primary";
      online = true;
    }
  } catch {
    online = false;
  }

  if (!online || source === "corrupt") {
    const local: LikedAd[] = ups.map((item) => ({
      ...item,
      liked_at: new Date(0).toISOString(),
    }));
    state.likes = local;
    state.ready = true;
    state.error = online
      ? "Liked list on the server needs attention. Showing this phone's likes."
      : null;
    publish();
    return;
  }

  const plan = planLikeSync({ server, localUps: ups, outbox, merged });
  state.likes = plan.liked;
  writeLocal(plan.liked);
  if (plan.ops.length === 0) {
    try {
      localStorage.setItem(LIKE_MERGED_KEY, "1");
    } catch {
      /* ignore */
    }
  } else {
    writeOutbox(plan.ops.map((op) => ({ ...op, id: opId() })));
  }
  state.ready = true;
  publish();
  if (plan.ops.length > 0) await flush();
}

export function isLiked(brandSlug: string, adId: string): boolean {
  const key = removedKey(brandSlug, adId);
  return state.likes.some(
    (item) => removedKey(item.brand_slug, item.ad_id) === key
  );
}

export function likeAd(brandSlug: string, adId: string): void {
  if (!isSafeAdKey(brandSlug, adId)) return;
  const liked_at = new Date().toISOString();
  const key = removedKey(brandSlug, adId);
  if (!state.likes.some((item) => removedKey(item.brand_slug, item.ad_id) === key)) {
    state.likes = [
      { brand_slug: brandSlug, ad_id: adId, liked_at },
      ...state.likes,
    ];
    writeLocal(state.likes);
  }
  enqueue({ action: "like", brand_slug: brandSlug, ad_id: adId, liked_at });
  publish();
}

export function unlikeAd(brandSlug: string, adId: string): void {
  if (!isSafeAdKey(brandSlug, adId)) return;
  const key = removedKey(brandSlug, adId);
  state.likes = state.likes.filter(
    (item) => removedKey(item.brand_slug, item.ad_id) !== key
  );
  writeLocal(state.likes);
  enqueue({ action: "unlike", brand_slug: brandSlug, ad_id: adId });
  publish();
}

/** Test hook. */
export function resetLikeClientForTests(): void {
  booted = false;
  state.ready = false;
  state.likes = [];
  state.syncing = false;
  state.error = null;
  firstQueuedAt = 0;
  retryMs = 5000;
  if (timer) clearTimeout(timer);
  if (retryTimer) clearTimeout(retryTimer);
  timer = null;
  retryTimer = null;
  inflight = null;
}
