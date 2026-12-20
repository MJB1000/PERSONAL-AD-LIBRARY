import { promises as fs } from "fs";
import path from "path";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { after } from "next/server";
import type { Ad } from "./types";
import {
  DOWNVOTED_BACKUP_PATH,
  DOWNVOTED_BLOB_PATH,
  canonicalDownvotedAt,
  isDueForDeletion,
  parseDownvotedFile,
  serializeDownvotedFile,
  withVariantDownvote,
  withoutDownvotes,
  withoutMatchingDownvotes,
  type DownvoteSource,
  type DownvotedAd,
} from "./downvotes";
import { isSafeAdKey, removedKey } from "./removals";
import {
  getR2Bucket,
  getR2Client,
  isR2Conflict,
  isR2Configured,
  isR2NotFound,
  quotedEtag,
  s3ErrorMessage,
  sdkBodyText,
  StorageNotConfiguredError,
} from "./r2";
import { deleteAdMedia, recordRemoval } from "./removedAdsStore";
import { readVariantIndex, siblingIds } from "./variantGroups";

export type DownvoteSnapshot = {
  items: DownvotedAd[];
  etag: string | null;
  source: DownvoteSource;
};

type ObjectBody = {
  text: string | null;
  etag: string | null;
  missing: boolean;
};

async function bodyText(body: unknown): Promise<string | null> {
  return sdkBodyText(body);
}

async function readObject(key: string): Promise<ObjectBody> {
  try {
    const result = await getR2Client().send(
      new GetObjectCommand({ Bucket: getR2Bucket(), Key: key })
    );
    return {
      text: await bodyText(result.Body),
      etag: result.ETag || null,
      missing: false,
    };
  } catch (err) {
    if (isR2NotFound(err)) return { text: null, etag: null, missing: true };
    throw err;
  }
}

async function writeObject(
  key: string,
  body: string,
  precondition: { etag: string | null; missing: boolean }
): Promise<void> {
  await getR2Client().send(
    new PutObjectCommand({
      Bucket: getR2Bucket(),
      Key: key,
      Body: body,
      ContentType: "application/json",
      CacheControl: "max-age=60",
      ...(precondition.etag
        ? { IfMatch: quotedEtag(precondition.etag) }
        : precondition.missing
          ? { IfNoneMatch: "*" }
          : {}),
    })
  );
}

/** Best-effort second copy. A backup failure does not fail the user's vote. */
async function writeBackup(body: string): Promise<void> {
  try {
    await getR2Client().send(
      new PutObjectCommand({
        Bucket: getR2Bucket(),
        Key: DOWNVOTED_BACKUP_PATH,
        Body: body,
        ContentType: "application/json",
        CacheControl: "max-age=60",
      })
    );
  } catch (err) {
    console.error("downvoted backup write failed", s3ErrorMessage(err));
  }
}

/**
 * Read the downvote list.
 * Missing primary + valid backup: repair the primary and return the backup.
 * Missing both: source "missing" (the client may rebuild from its outbox).
 * Unreadable primary + valid backup: return the backup.
 * Unreadable everything: source "corrupt", items empty. Do not wipe the object.
 */
export async function readDownvotedSnapshot(): Promise<DownvoteSnapshot> {
  if (!isR2Configured()) return { items: [], etag: null, source: "missing" };

  let primary: ObjectBody;
  try {
    primary = await readObject(DOWNVOTED_BLOB_PATH);
  } catch (err) {
    console.error("downvoted list unreadable", s3ErrorMessage(err));
    return readBackupOrCorrupt();
  }

  if (!primary.missing && primary.text != null) {
    const items = parseDownvotedFile(primary.text);
    if (items) return { items, etag: primary.etag, source: "primary" };
    console.error("downvoted list is corrupt; trying the backup copy");
    const backup = await readBackupItems();
    if (backup) {
      await repairPrimary(backup.raw, primary.etag, false);
      return { items: backup.items, etag: primary.etag, source: "backup" };
    }
    return { items: [], etag: primary.etag, source: "corrupt" };
  }

  if (primary.missing) {
    const backup = await readBackupItems();
    if (!backup) return { items: [], etag: null, source: "missing" };
    await repairPrimary(backup.raw, null, true);
    return { items: backup.items, etag: null, source: "backup" };
  }

  return readBackupOrCorrupt();
}

async function readBackupOrCorrupt(): Promise<DownvoteSnapshot> {
  try {
    const backup = await readBackupItems();
    if (backup) return { items: backup.items, etag: null, source: "backup" };
  } catch (err) {
    console.error("downvoted backup unreadable", s3ErrorMessage(err));
  }
  return { items: [], etag: null, source: "corrupt" };
}

async function readBackupItems(): Promise<{ items: DownvotedAd[]; raw: string } | null> {
  let backup: ObjectBody;
  try {
    backup = await readObject(DOWNVOTED_BACKUP_PATH);
  } catch (err) {
    console.error("downvoted backup unreadable", s3ErrorMessage(err));
    return null;
  }
  if (backup.missing || backup.text == null) return null;
  const items = parseDownvotedFile(backup.text);
  if (!items) return null;
  return { items, raw: serializeDownvotedFile(items) };
}

async function repairPrimary(
  raw: string,
  etag: string | null,
  missing: boolean
): Promise<void> {
  try {
    await writeObject(DOWNVOTED_BLOB_PATH, raw, { etag, missing });
  } catch (err) {
    if (!isR2Conflict(err)) {
      console.error("downvoted primary repair failed", s3ErrorMessage(err));
    }
  }
}

/** Items only. Pages that render the viewer call the purge separately. */
export async function readDownvotedAds(): Promise<DownvotedAd[]> {
  try {
    const snapshot = await readDownvotedSnapshot();
    return snapshot.items;
  } catch (err) {
    console.error("downvoted list unreadable", s3ErrorMessage(err));
    return [];
  }
}

type MutateResult = {
  items: DownvotedAd[];
  changed: boolean;
};

/**
 * A phone can vote several cards before the first write finishes.
 * Each attempt pays for a fresh read, so a short burst still lands
 * before the function gives up.
 */
const WRITE_ATTEMPTS = 12;

function waitForConflictRetry(attempt: number): Promise<void> {
  if (process.env.NODE_ENV === "test") return Promise.resolve();
  const step = 25 * (attempt + 1);
  const wait = step + Math.floor(Math.random() * step);
  return new Promise((resolve) => setTimeout(resolve, wait));
}

async function mutateDownvoted(
  mutate: (items: DownvotedAd[]) => MutateResult
): Promise<DownvotedAd[]> {
  if (!isR2Configured()) throw new StorageNotConfiguredError();
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const current = await readDownvotedSnapshot();
    const broken = current.source === "corrupt";
    const base = broken ? [] : current.items;
    const next = mutate(base);
    // Never overwrite a corrupt object with an unchanged (empty) list.
    if (!next.changed) return base;
    const body = serializeDownvotedFile(next.items);
    try {
      await writeObject(DOWNVOTED_BLOB_PATH, body, {
        etag: current.etag,
        missing: !current.etag,
      });
      await writeBackup(body);
      return next.items;
    } catch (err) {
      if (attempt === WRITE_ATTEMPTS - 1 || !isR2Conflict(err)) throw err;
      await waitForConflictRetry(attempt);
    }
  }
  throw new Error("Could not update the downvote list");
}

export async function recordDownvotes(
  brandSlug: string,
  adIds: string[],
  downvotedAtInput?: unknown,
  nowMs: number = Date.now()
): Promise<{ already: boolean; downvoted_at: string }> {
  const ids = [...new Set(adIds)].filter((adId) => isSafeAdKey(brandSlug, adId));
  if (ids.length === 0) throw new Error("Invalid ad");
  const downvotedAt = canonicalDownvotedAt(downvotedAtInput, nowMs);
  let already = false;
  let storedAt = downvotedAt;
  await mutateDownvoted((items) => {
    const merged = withVariantDownvote(items, brandSlug, ids, downvotedAt);
    already = merged.already;
    storedAt = merged.downvoted_at;
    return { items: merged.downvoted, changed: merged.changed };
  });
  return { already, downvoted_at: storedAt };
}

export async function recordDownvote(
  brandSlug: string,
  adId: string,
  downvotedAtInput?: unknown,
  nowMs: number = Date.now()
): Promise<{ already: boolean; downvoted_at: string }> {
  return recordDownvotes(brandSlug, [adId], downvotedAtInput, nowMs);
}

export async function restoreDownvotes(
  brandSlug: string,
  adIds: string[]
): Promise<{ restored: boolean }> {
  const ids = [...new Set(adIds)].filter((adId) => isSafeAdKey(brandSlug, adId));
  if (ids.length === 0) throw new Error("Invalid ad");
  let restored = false;
  await mutateDownvoted((items) => {
    const next = withoutDownvotes(items, brandSlug, ids);
    restored = next.changed;
    return { items: next.downvoted, changed: next.changed };
  });
  return { restored };
}

export async function restoreDownvote(
  brandSlug: string,
  adId: string
): Promise<{ restored: boolean }> {
  return restoreDownvotes(brandSlug, [adId]);
}

type CatalogAd = Pick<Ad, "brand_slug" | "ad_id" | "posters" | "videos">;

/** One catalog parse per purge. The old path re-read ads.json for every sibling. */
async function catalogByKey(): Promise<Map<string, CatalogAd>> {
  const raw = await fs.readFile(
    path.join(process.cwd(), "public", "data", "ads.json"),
    "utf8"
  );
  const catalog = JSON.parse(raw) as Ad[];
  return new Map(catalog.map((ad) => [removedKey(ad.brand_slug, ad.ad_id), ad]));
}

export type PurgedDownvote = {
  brand_slug: string;
  ad_id: string;
  downvoted_at: string;
  media_deleted: number;
  media_error: string | null;
};

/**
 * Permanently remove downvotes that are at least 24 hours old.
 * One list read when nothing is due. Expired rows are checked again
 * immediately before any media delete. Idempotent: denylist insert and
 * media delete tolerate a previous attempt.
 *
 * `budgetMs` stops the loop and leaves the rest for the next run. A page
 * load must not walk the whole due list: each row is a few R2 round trips,
 * and a full backlog holds the response until the function is killed.
 */
export async function purgeExpiredDownvotes(
  nowMs: number = Date.now(),
  options?: { budgetMs?: number }
): Promise<{ deleted: PurgedDownvote[]; deferred: number }> {
  if (!isR2Configured()) return { deleted: [], deferred: 0 };

  const first = await readDownvotedSnapshot();
  if (first.source === "missing" || first.source === "corrupt") {
    return { deleted: [], deferred: 0 };
  }
  const due = first.items.filter((item) =>
    isDueForDeletion(item.downvoted_at, nowMs)
  );
  if (due.length === 0) return { deleted: [], deferred: 0 };

  const started = Date.now();
  const budget = options?.budgetMs;
  const handled = new Set<string>();
  const deleted: PurgedDownvote[] = [];
  let catalog: Map<string, CatalogAd> | null = null;
  let index = 0;

  for (; index < due.length; index += 1) {
    if (budget != null && Date.now() - started >= budget) break;
    const candidate = due[index]!;
    const candidateKey = removedKey(candidate.brand_slug, candidate.ad_id);
    if (handled.has(candidateKey)) continue;

    const fresh = await readDownvotedSnapshot();
    const current = fresh.items.find(
      (item) =>
        item.brand_slug === candidate.brand_slug &&
        item.ad_id === candidate.ad_id
    );
    if (!current || current.downvoted_at !== candidate.downvoted_at) {
      console.log(
        JSON.stringify({
          event: "purge-downvoted-skip",
          reason: "row-changed",
          brand_slug: candidate.brand_slug,
          ad_id: candidate.ad_id,
          downvoted_at: candidate.downvoted_at,
        })
      );
      continue;
    }
    if (!isDueForDeletion(current.downvoted_at, nowMs)) {
      console.log(
        JSON.stringify({
          event: "purge-downvoted-skip",
          reason: "younger-than-24h",
          brand_slug: current.brand_slug,
          ad_id: current.ad_id,
          downvoted_at: current.downvoted_at,
          now: new Date(nowMs).toISOString(),
        })
      );
      continue;
    }

    const ids = siblingIds(readVariantIndex(), current.brand_slug, current.ad_id);
    if (!catalog) {
      try {
        catalog = await catalogByKey();
      } catch (err) {
        console.error("catalog read failed during purge", s3ErrorMessage(err));
        catalog = new Map();
      }
    }
    let mediaDeleted = 0;
    let mediaError: string | null = null;
    for (const id of ids) {
      const ad = catalog.get(removedKey(current.brand_slug, id)) ?? null;
      await recordRemoval(current.brand_slug, id);
      const media = await deleteAdMedia(
        ad ?? {
          brand_slug: current.brand_slug,
          ad_id: id,
          posters: [],
          videos: [],
        }
      );
      mediaDeleted += media.deleted;
      if (media.error) mediaError = media.error;
      handled.add(removedKey(current.brand_slug, id));
    }
    await mutateDownvoted((items) => {
      const next = withoutMatchingDownvotes(
        items,
        items
          .filter((item) => item.brand_slug === current.brand_slug && ids.includes(item.ad_id))
          .map((item) =>
            item.ad_id === current.ad_id ? current : item
          )
      );
      return { items: next.downvoted, changed: next.changed };
    });

    const row: PurgedDownvote = {
      brand_slug: current.brand_slug,
      ad_id: current.ad_id,
      downvoted_at: current.downvoted_at,
      media_deleted: mediaDeleted,
      media_error: mediaError,
    };
    deleted.push(row);
    console.log(JSON.stringify({ event: "purge-downvoted", ...row }));
  }

  let deferred = 0;
  for (let rest = index; rest < due.length; rest += 1) {
    const item = due[rest]!;
    if (!handled.has(removedKey(item.brand_slug, item.ad_id))) deferred += 1;
  }
  return { deleted, deferred };
}

/**
 * Read the downvote list without repairing a missing or corrupt object.
 * Health checks use this so a probe cannot write `_viewer` state.
 */
export async function readDownvotedItemsReadonly(): Promise<DownvotedAd[]> {
  if (!isR2Configured()) return [];
  try {
    const primary = await readObject(DOWNVOTED_BLOB_PATH);
    if (primary.text) {
      const items = parseDownvotedFile(primary.text);
      if (items) return items;
    }
  } catch (err) {
    console.error("downvoted list unreadable", s3ErrorMessage(err));
  }
  try {
    const backup = await readObject(DOWNVOTED_BACKUP_PATH);
    if (!backup.text) return [];
    return parseDownvotedFile(backup.text) ?? [];
  } catch (err) {
    console.error("downvoted backup unreadable", s3ErrorMessage(err));
    return [];
  }
}

let purgeInflight: Promise<void> | null = null;
let lastPurgeMs = 0;

/** A page-load purge may delete one or two rows. The daily cron finishes the rest. */
const OPPORTUNISTIC_PURGE_BUDGET_MS = 1500;

/** At most one purge per process every 15s. Failures are logged, not thrown. */
export function purgeExpiredDownvotesSoon(nowMs?: number): Promise<void> {
  if (!isR2Configured()) return Promise.resolve();
  const now = Date.now();
  if (purgeInflight) return purgeInflight;
  if (now - lastPurgeMs < 15_000) return Promise.resolve();
  purgeInflight = purgeExpiredDownvotes(nowMs, {
    budgetMs: OPPORTUNISTIC_PURGE_BUDGET_MS,
  })
    .then(() => undefined)
    .catch((err) => {
      console.error("opportunistic downvote purge failed", s3ErrorMessage(err));
    })
    .finally(() => {
      purgeInflight = null;
      lastPurgeMs = Date.now();
    });
  return purgeInflight;
}

/**
 * Run the opportunistic purge after the response is sent.
 * Callers must not await this. Awaiting the purge is what left Vote on a
 * skeleton: one request walked every expired row before it wrote a byte.
 */
export function scheduleViewerPurge(nowMs?: number): void {
  if (!isR2Configured()) return;
  try {
    // Synchronous so this stays inside the request scope. The callback runs
    // after the response, which is what keeps Vote from waiting on R2 deletes.
    after(() => {
      void purgeExpiredDownvotesSoon(nowMs);
    });
  } catch (err) {
    console.error(
      "could not schedule downvote purge",
      err instanceof Error ? err.message : err
    );
  }
}

export function resetDownvotePurgeForTests(): void {
  purgeInflight = null;
  lastPurgeMs = 0;
}
