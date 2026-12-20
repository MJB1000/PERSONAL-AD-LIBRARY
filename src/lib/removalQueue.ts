import {
  beginRemoval,
  commitRemoval,
  readCommittedRemovalKeys,
  requestAdDownvote,
  requestAdRemoval,
  requestAdRestore,
  rollbackRemoval,
  uncommitRemoval,
} from "./removalClient";
import {
  forgetDeviceDownvote,
  rememberDeviceDownvote,
} from "./deviceDownvotes";
import { isSafeAdKey, removedKey } from "./removals";
import { readVotes, voteKey, writeVotes } from "./votes";

/** How long a downvote can be undone before it is saved to the server. */
export const UNDO_MS = 5000;

export const CURATION_EVENT = "ad-archive-curation";
const PENDING_STORAGE_KEY = "ad-archive-pending-removals";
const OUTBOX_KEY = "ad-archive-vote-outbox";
const COUNT_KEY = "ad-archive-deleted-count";
const ERROR_MS = 8000;

export type QueueKind = "downvote" | "remove" | "restore";

type Job = {
  brandSlug: string;
  adId: string;
  kind: QueueKind;
  downvotedAt: string;
  attempts: number;
};

type Pending = Job & {
  timer: ReturnType<typeof setTimeout>;
  expiresAt: number;
};

type OutboxOp = Job;

export type CurationSnapshot = {
  pending: {
    brandSlug: string;
    adId: string;
    expiresAt: number;
    kind: QueueKind;
  } | null;
  deletedCount: number;
  error: string | null;
  notice: string | null;
};

const pending = new Map<string, Pending>();
const inflight = new Map<string, Job>();
const cancelled = new Set<string>();

let listening = false;
let booted = false;
let unloading = false;
let errorMessage: string | null = null;
let noticeMessage: string | null = null;
let errorTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function publish() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(CURATION_EVENT, { detail: getCurationSnapshot() })
  );
}

function readCount(): number {
  if (typeof window === "undefined") return 0;
  try {
    const n = Number(sessionStorage.getItem(COUNT_KEY));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function bumpCount() {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(COUNT_KEY, String(readCount() + 1));
  } catch {
    /* ignore */
  }
}

function forgetVote(brandSlug: string, adId: string) {
  const votes = readVotes();
  const key = voteKey(brandSlug, adId);
  if (votes[key] == null) return;
  delete votes[key];
  writeVotes(votes);
}

function showMessage(kind: "error" | "notice", message: string) {
  if (kind === "error") errorMessage = message;
  else noticeMessage = message;
  if (errorTimer != null) clearTimeout(errorTimer);
  errorTimer = setTimeout(() => {
    errorMessage = null;
    noticeMessage = null;
    errorTimer = null;
    publish();
  }, ERROR_MS);
  publish();
}

export function dismissCurationMessage() {
  errorMessage = null;
  noticeMessage = null;
  if (errorTimer != null) clearTimeout(errorTimer);
  errorTimer = null;
  publish();
}

function persistPending() {
  if (typeof window === "undefined") return;
  try {
    if (pending.size === 0) {
      sessionStorage.removeItem(PENDING_STORAGE_KEY);
      return;
    }
    const rows = [...pending.values()].map((item) => ({
      brandSlug: item.brandSlug,
      adId: item.adId,
      kind: item.kind,
      downvotedAt: item.downvotedAt,
    }));
    sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(rows));
  } catch {
    /* ignore */
  }
}

function readOutbox(): OutboxOp[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: OutboxOp[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const brandSlug = (item as { brandSlug?: unknown }).brandSlug;
      const adId = (item as { adId?: unknown }).adId;
      const kind = (item as { kind?: unknown }).kind;
      const downvotedAt = (item as { downvotedAt?: unknown }).downvotedAt;
      const attempts = (item as { attempts?: unknown }).attempts;
      if (typeof brandSlug !== "string" || typeof adId !== "string") continue;
      if (!isSafeAdKey(brandSlug, adId)) continue;
      if (kind !== "downvote" && kind !== "remove" && kind !== "restore") continue;
      out.push({
        brandSlug,
        adId,
        kind,
        downvotedAt:
          typeof downvotedAt === "string"
            ? downvotedAt
            : new Date(0).toISOString(),
        attempts: typeof attempts === "number" && attempts > 0 ? Math.floor(attempts) : 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function writeOutbox(ops: OutboxOp[]) {
  if (typeof window === "undefined") return;
  try {
    if (ops.length === 0) localStorage.removeItem(OUTBOX_KEY);
    else localStorage.setItem(OUTBOX_KEY, JSON.stringify(ops));
  } catch {
    /* ignore */
  }
}

function enqueueOutbox(op: OutboxOp, schedule: boolean) {
  const key = removedKey(op.brandSlug, op.adId);
  const next = readOutbox().filter(
    (item) => removedKey(item.brandSlug, item.adId) !== key || item.kind !== op.kind
  );
  next.push(op);
  writeOutbox(next);
  if (schedule) scheduleRetry();
}

function dropOutbox(brandSlug: string, adId: string) {
  const key = removedKey(brandSlug, adId);
  writeOutbox(
    readOutbox().filter((item) => removedKey(item.brandSlug, item.adId) !== key)
  );
}

function backoff(attempts: number): number {
  const step = Math.min(Math.max(attempts - 1, 0), 6);
  return Math.min(60_000, 1000 * 2 ** step);
}

function scheduleRetry() {
  const ops = readOutbox();
  if (ops.length === 0 || unloading) return;
  const wait = Math.min(...ops.map((op) => backoff(Math.max(op.attempts, 1))));
  if (retryTimer != null) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushOutbox();
  }, wait);
}

export function readPendingRemovalKeys(): Set<string> {
  const keys = new Set<string>();
  if (typeof window === "undefined") return keys;
  try {
    const raw = sessionStorage.getItem(PENDING_STORAGE_KEY);
    if (!raw) return keys;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return keys;
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const brandSlug = (item as { brandSlug?: unknown }).brandSlug;
      const adId = (item as { adId?: unknown }).adId;
      if (typeof brandSlug !== "string" || typeof adId !== "string") continue;
      if (!isSafeAdKey(brandSlug, adId)) continue;
      keys.add(removedKey(brandSlug, adId));
    }
  } catch {
    /* ignore */
  }
  return keys;
}

/** Committed session keys, the undo window, and the retry outbox. */
export function removalHiddenKeys(): Set<string> {
  const keys = readCommittedRemovalKeys();
  for (const item of pending.values()) {
    keys.add(removedKey(item.brandSlug, item.adId));
  }
  for (const key of readPendingRemovalKeys()) keys.add(key);
  for (const key of inflight.keys()) keys.add(key);
  for (const item of readOutbox()) {
    if (item.kind !== "restore") {
      keys.add(removedKey(item.brandSlug, item.adId));
    }
  }
  return keys;
}

export function getCurationSnapshot(): CurationSnapshot {
  let latest: Pending | null = null;
  for (const item of pending.values()) {
    if (!latest || item.expiresAt >= latest.expiresAt) latest = item;
  }
  return {
    pending: latest
      ? {
          brandSlug: latest.brandSlug,
          adId: latest.adId,
          expiresAt: latest.expiresAt,
          kind: latest.kind,
        }
      : null,
    deletedCount: readCount(),
    error: errorMessage,
    notice: noticeMessage,
  };
}

function endpoint(kind: QueueKind | "restore"): string {
  if (kind === "remove") return "/api/ads/remove";
  if (kind === "restore") return "/api/ads/restore";
  return "/api/ads/downvote";
}

function postUnload(job: Job) {
  const body = JSON.stringify({
    brand_slug: job.brandSlug,
    ad_id: job.adId,
    downvoted_at: job.downvotedAt,
  });
  const url = endpoint(job.kind);
  try {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const ok = navigator.sendBeacon(
        url,
        new Blob([body], { type: "application/json" })
      );
      if (ok) return;
    }
  } catch {
    /* fall through */
  }
  try {
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      keepalive: true,
      cache: "no-store",
      body,
    });
  } catch {
    /* the tab is closing */
  }
}

function sealUnload(job: Job) {
  const key = removedKey(job.brandSlug, job.adId);
  const already = readCommittedRemovalKeys().has(key);
  if (job.kind === "downvote") {
    rememberDeviceDownvote({
      brandSlug: job.brandSlug,
      adId: job.adId,
      downvotedAt: job.downvotedAt,
    });
  }
  enqueueOutbox({ ...job, attempts: Math.max(job.attempts, 1) }, false);
  forgetVote(job.brandSlug, job.adId);
  if (!already) bumpCount();
  commitRemoval(job.brandSlug, job.adId);
  postUnload(job);
}

async function finishJob(job: Job) {
  const key = removedKey(job.brandSlug, job.adId);
  if (job.kind === "restore") {
    inflight.set(key, job);
    try {
      const result = await requestAdRestore(job.brandSlug, job.adId);
      inflight.delete(key);
      if (unloading) return;
      if (!result.ok) {
        if (result.retryable) {
          enqueueOutbox({ ...job, attempts: job.attempts + 1 }, true);
          showMessage("notice", `Saved on this phone. ${result.error}`);
          return;
        }
        dropOutbox(job.brandSlug, job.adId);
        showMessage("error", result.error);
        return;
      }
      dropOutbox(job.brandSlug, job.adId);
      forgetDeviceDownvote(job.brandSlug, job.adId);
      if (readCommittedRemovalKeys().has(key)) uncommitRemoval(job.brandSlug, job.adId);
      window.dispatchEvent(new CustomEvent("ad-archive-restored"));
      publish();
    } catch {
      inflight.delete(key);
      if (unloading) return;
      enqueueOutbox({ ...job, attempts: job.attempts + 1 }, true);
      showMessage("notice", "Saved on this phone. Will retry.");
    }
    return;
  }
  if (cancelled.has(key) && job.kind === "downvote") {
    dropOutbox(job.brandSlug, job.adId);
    return;
  }
  inflight.set(key, job);
  try {
    const result =
      job.kind === "remove"
        ? await requestAdRemoval(job.brandSlug, job.adId)
        : await requestAdDownvote(job.brandSlug, job.adId, job.downvotedAt);
    inflight.delete(key);
    if (unloading) return;
    if (cancelled.has(key) && job.kind === "downvote") {
      dropOutbox(job.brandSlug, job.adId);
      void requestAdRestore(job.brandSlug, job.adId);
      return;
    }
    if (!result.ok) {
      if (result.retryable) {
        if (job.kind === "downvote") {
          rememberDeviceDownvote({
            brandSlug: job.brandSlug,
            adId: job.adId,
            downvotedAt: job.downvotedAt,
          });
        }
        enqueueOutbox({ ...job, attempts: job.attempts + 1 }, true);
        showMessage(
          "notice",
          `Saved on this phone. ${result.error}`
        );
        return;
      }
      dropOutbox(job.brandSlug, job.adId);
      if (job.kind === "downvote") forgetDeviceDownvote(job.brandSlug, job.adId);
      rollbackRemoval(job.brandSlug, job.adId, result.error);
      showMessage(
        "error",
        job.kind === "remove"
          ? `Delete failed. ${result.error}`
          : `Downvote failed. ${result.error}`
      );
      return;
    }
    dropOutbox(job.brandSlug, job.adId);
    if (job.kind === "downvote") {
      const at =
        "downvoted_at" in result && result.downvoted_at
          ? result.downvoted_at
          : job.downvotedAt;
      rememberDeviceDownvote({
        brandSlug: job.brandSlug,
        adId: job.adId,
        downvotedAt: at,
      });
    } else {
      forgetDeviceDownvote(job.brandSlug, job.adId);
    }
    forgetVote(job.brandSlug, job.adId);
    const already = readCommittedRemovalKeys().has(key);
    if (!already) bumpCount();
    const mediaError =
      "mediaError" in result && result.mediaError ? result.mediaError : undefined;
    commitRemoval(job.brandSlug, job.adId, mediaError);
    if (mediaError) showMessage("notice", mediaError);
    else publish();
  } catch {
    inflight.delete(key);
    if (unloading) return;
    enqueueOutbox({ ...job, attempts: job.attempts + 1 }, true);
    showMessage("notice", "Saved on this phone. Will retry.");
  }
}

async function flushOutbox() {
  const ops = readOutbox();
  for (const op of ops) {
    if (inflight.has(removedKey(op.brandSlug, op.adId))) continue;
    await finishJob(op);
  }
}

function takePending(): Pending[] {
  const items = [...pending.values()];
  for (const item of items) {
    clearTimeout(item.timer);
    pending.delete(removedKey(item.brandSlug, item.adId));
  }
  persistPending();
  return items;
}

/** Start the server write for every open undo. Used by the next vote and by tab hide. */
export function flushPendingRemovals() {
  const items = takePending();
  for (const item of items) void finishJob(item);
  if (items.length > 0) publish();
}

function onVisibility() {
  if (typeof document === "undefined") return;
  if (document.visibilityState === "hidden") flushPendingRemovals();
  else void flushOutbox();
}

function onPageHide() {
  unloading = true;
  if (retryTimer != null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const items = [...takePending(), ...inflight.values()];
  inflight.clear();
  const seen = new Set<string>();
  for (const item of items) {
    const key = removedKey(item.brandSlug, item.adId);
    if (seen.has(key)) continue;
    seen.add(key);
    sealUnload(item);
  }
  for (const op of readOutbox()) {
    const key = removedKey(op.brandSlug, op.adId);
    if (seen.has(key)) continue;
    seen.add(key);
    postUnload(op);
  }
  publish();
}

function onPageShow() {
  unloading = false;
  // pagehide drops the retry timer. Send anything still saved on this phone.
  void flushOutbox();
}

function onOnline() {
  void flushOutbox();
}

function ensureListeners() {
  if (listening || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  listening = true;
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("online", onOnline);
}

function resumeOrphans() {
  if (typeof window === "undefined") return;
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(PENDING_STORAGE_KEY);
    sessionStorage.removeItem(PENDING_STORAGE_KEY);
  } catch {
    return;
  }
  if (!raw) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(parsed)) return;
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const brandSlug = (item as { brandSlug?: unknown }).brandSlug;
    const adId = (item as { adId?: unknown }).adId;
    const kind = (item as { kind?: unknown }).kind;
    const downvotedAt = (item as { downvotedAt?: unknown }).downvotedAt;
    if (typeof brandSlug !== "string" || typeof adId !== "string") continue;
    if (!isSafeAdKey(brandSlug, adId)) continue;
    const job: Job = {
      brandSlug,
      adId,
      kind:
        kind === "remove" ? "remove" : kind === "restore" ? "restore" : "downvote",
      downvotedAt:
        typeof downvotedAt === "string" ? downvotedAt : new Date().toISOString(),
      attempts: 0,
    };
    if (job.kind !== "restore") beginRemoval(brandSlug, adId);
    void finishJob(job);
  }
}

export function initRemovalQueue() {
  ensureListeners();
  if (booted) return;
  booted = true;
  resumeOrphans();
  void flushOutbox();
}

function arm(
  brandSlug: string,
  adId: string,
  kind: QueueKind,
  downvotedAt: string
) {
  initRemovalQueue();
  if (!isSafeAdKey(brandSlug, adId)) {
    showMessage("error", "That ad could not be updated.");
    return;
  }
  const key = removedKey(brandSlug, adId);
  cancelled.delete(key);

  for (const item of [...pending.values()]) {
    const itemKey = removedKey(item.brandSlug, item.adId);
    if (itemKey === key) continue;
    clearTimeout(item.timer);
    pending.delete(itemKey);
    void finishJob(item);
  }

  const existing = pending.get(key);
  if (existing) clearTimeout(existing.timer);

  beginRemoval(brandSlug, adId);
  const expiresAt = Date.now() + UNDO_MS;
  const job: Job = { brandSlug, adId, kind, downvotedAt, attempts: 0 };
  const timer = setTimeout(() => {
    const current = pending.get(key);
    if (!current || current.expiresAt !== expiresAt) return;
    pending.delete(key);
    persistPending();
    publish();
    void finishJob(current);
  }, UNDO_MS);

  pending.set(key, { ...job, timer, expiresAt });
  persistPending();
  publish();
}

/** Hide the ad now. After the undo window it is saved to the Downvoted list. */
export function scheduleRemoval(brandSlug: string, adId: string): void {
  arm(brandSlug, adId, "downvote", new Date().toISOString());
}

/** Delete now. Same undo window, then the permanent remove API. */
export function schedulePermanentRemoval(brandSlug: string, adId: string): void {
  arm(brandSlug, adId, "remove", new Date().toISOString());
}

/**
 * The server copy of the downvote list was missing or corrupt.
 * Send this phone's copy again. No undo toast — the person already voted.
 */
export function replayDownvote(
  brandSlug: string,
  adId: string,
  downvotedAt: string
): void {
  initRemovalQueue();
  if (!isSafeAdKey(brandSlug, adId)) return;
  const key = removedKey(brandSlug, adId);
  if (cancelled.has(key) || pending.has(key) || inflight.has(key)) return;
  beginRemoval(brandSlug, adId);
  rememberDeviceDownvote({ brandSlug, adId, downvotedAt });
  void finishJob({
    brandSlug,
    adId,
    kind: "downvote",
    downvotedAt,
    attempts: 0,
  });
}

/** Restore is idempotent and retried until the server confirms. */
export function queueRestore(brandSlug: string, adId: string): void {
  initRemovalQueue();
  if (!isSafeAdKey(brandSlug, adId)) return;
  cancelQueuedDownvote(brandSlug, adId);
  void finishJob({
    brandSlug,
    adId,
    kind: "restore",
    downvotedAt: new Date().toISOString(),
    attempts: 0,
  });
}

/** Drop a queued downvote locally. A server restore is sent separately when needed. */
export function cancelQueuedDownvote(brandSlug: string, adId: string): void {
  const key = removedKey(brandSlug, adId);
  cancelled.add(key);
  const item = pending.get(key);
  if (item) {
    clearTimeout(item.timer);
    pending.delete(key);
    persistPending();
  }
  dropOutbox(brandSlug, adId);
  forgetDeviceDownvote(brandSlug, adId);
  if (readCommittedRemovalKeys().has(key)) uncommitRemoval(brandSlug, adId);
  else rollbackRemoval(brandSlug, adId);
  publish();
}

export function undoRemoval(brandSlug: string, adId: string): boolean {
  const key = removedKey(brandSlug, adId);
  const item = pending.get(key);
  if (!item) return false;
  clearTimeout(item.timer);
  pending.delete(key);
  persistPending();
  cancelled.add(key);
  rollbackRemoval(brandSlug, adId);
  publish();
  return true;
}

export function undoLatest(): boolean {
  let latest: Pending | null = null;
  for (const item of pending.values()) {
    if (!latest || item.expiresAt >= latest.expiresAt) latest = item;
  }
  if (!latest) return false;
  return undoRemoval(latest.brandSlug, latest.adId);
}

export function resetRemovalQueueForTests() {
  for (const item of pending.values()) clearTimeout(item.timer);
  pending.clear();
  inflight.clear();
  cancelled.clear();
  unloading = false;
  errorMessage = null;
  noticeMessage = null;
  if (errorTimer != null) clearTimeout(errorTimer);
  errorTimer = null;
  if (retryTimer != null) clearTimeout(retryTimer);
  retryTimer = null;
  if (listening && typeof window !== "undefined" && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("online", onOnline);
  }
  listening = false;
  booted = false;
  if (typeof window !== "undefined") {
    try {
      sessionStorage.removeItem(PENDING_STORAGE_KEY);
      sessionStorage.removeItem(COUNT_KEY);
      sessionStorage.removeItem("ad-archive-removed-keys");
      localStorage.removeItem(OUTBOX_KEY);
      localStorage.removeItem("ad-archive-device-downvotes");
    } catch {
      /* ignore */
    }
  }
}
