import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import type { Ad } from "./types";
import {
  REMOVED_ADS_BLOB_PATH,
  adMediaPrefix,
  blobKeysForAd,
  isSafeAdKey,
  parseRemovedAdsFile,
  serializeRemovedAdsFile,
  withRemoval,
  type RemovedAd,
} from "./removals";
import {
  getR2Bucket,
  getR2Client,
  isR2Conflict,
  isR2Configured,
  isR2NotFound,
  logR2NotConfigured,
  quotedEtag,
  s3ErrorMessage,
  sdkBodyText,
  StorageNotConfiguredError,
} from "./r2";

export { StorageNotConfiguredError };

export class DenylistUnreadableError extends Error {
  constructor() {
    super("Removal list could not be read.");
    this.name = "DenylistUnreadableError";
  }
}

let warnedMissingConfig = false;

function warnMissingConfig(): void {
  if (warnedMissingConfig) return;
  warnedMissingConfig = true;
  logR2NotConfigured();
  console.warn(
    "The viewer still loads the full catalog. Downvote cannot permanently remove creatives until R2 is configured."
  );
}

type DenylistSnapshot = {
  removed: RemovedAd[];
  etag: string | null;
};

async function bodyText(body: unknown): Promise<string | null> {
  return sdkBodyText(body);
}

/**
 * Read the denylist. Missing R2 config or an R2 outage returns [] so pages
 * keep rendering. A missing object is an empty list, not an error.
 */
export async function readRemovedAds(): Promise<RemovedAd[]> {
  if (!isR2Configured()) {
    warnMissingConfig();
    return [];
  }
  try {
    const snapshot = await readDenylist();
    return snapshot.removed;
  } catch (err) {
    console.error(
      "removed-ads denylist unreadable; showing the full catalog",
      s3ErrorMessage(err)
    );
    return [];
  }
}

async function readDenylist(): Promise<DenylistSnapshot> {
  try {
    const result = await getR2Client().send(
      new GetObjectCommand({
        Bucket: getR2Bucket(),
        Key: REMOVED_ADS_BLOB_PATH,
      })
    );
    const text = await bodyText(result.Body);
    if (text == null) throw new DenylistUnreadableError();
    const removed = parseRemovedAdsFile(text);
    if (removed == null) throw new DenylistUnreadableError();
    return { removed, etag: result.ETag || null };
  } catch (err) {
    if (isR2NotFound(err)) return { removed: [], etag: null };
    throw err;
  }
}

/** Append one creative to the denylist. Retries when two removals race. */
export async function recordRemoval(
  brandSlug: string,
  adId: string
): Promise<{ already: boolean }> {
  if (!isR2Configured()) throw new StorageNotConfiguredError();
  if (!isSafeAdKey(brandSlug, adId)) {
    throw new Error("Invalid ad");
  }

  const client = getR2Client();
  const bucket = getR2Bucket();
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const current = await readDenylist();
    const merged = withRemoval(current.removed, brandSlug, adId);
    if (merged.already) return { already: true };

    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: REMOVED_ADS_BLOB_PATH,
          Body: serializeRemovedAdsFile(merged.removed),
          ContentType: "application/json",
          CacheControl: "max-age=60",
          ...(current.etag
            ? { IfMatch: quotedEtag(current.etag) }
            : { IfNoneMatch: "*" }),
        })
      );
      return { already: false };
    } catch (err) {
      if (attempt === maxAttempts - 1 || !isR2Conflict(err)) throw err;
    }
  }

  throw new Error("Could not record removal");
}

async function listKeys(prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  const client = getR2Client();
  const bucket = getR2Bucket();
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: token,
        MaxKeys: 1000,
      })
    );
    for (const object of page.Contents ?? []) {
      const key = object.Key;
      if (
        key &&
        key.startsWith(prefix) &&
        !key.includes("..") &&
        key !== REMOVED_ADS_BLOB_PATH
      ) {
        keys.push(key);
      }
    }
    if (page.IsTruncated && !page.NextContinuationToken) {
      throw new Error(
        "Media listing was truncated without a continuation token."
      );
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

async function deleteKeys(
  keys: string[]
): Promise<{ deleted: number; failures: string[] }> {
  const client = getR2Client();
  const bucket = getR2Bucket();
  let deleted = 0;
  const failures: string[] = [];

  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000);
    try {
      const result = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: chunk.map((Key) => ({ Key })),
            Quiet: false,
          },
        })
      );
      deleted += result.Deleted?.length ?? 0;
      const errors = result.Errors ?? [];
      if (result.Deleted == null && errors.length === 0) deleted += chunk.length;
      for (const error of errors) {
        if (error.Code === "NoSuchKey" || error.Code === "NotFound") {
          deleted += 1;
          continue;
        }
        failures.push(
          `${error.Key ?? "?"}: ${error.Message ?? error.Code ?? "delete failed"}`
        );
      }
    } catch {
      for (const key of chunk) {
        try {
          await client.send(
            new DeleteObjectCommand({ Bucket: bucket, Key: key })
          );
          deleted += 1;
        } catch (err) {
          if (isR2NotFound(err)) {
            deleted += 1;
            continue;
          }
          failures.push(`${key}: ${s3ErrorMessage(err)}`);
        }
      }
    }
  }

  return { deleted, failures };
}

/**
 * Delete every object for this creative: catalog paths plus anything
 * listed under `{brand}/{adId}/`. Does not touch the denylist object.
 */
export async function deleteAdMedia(
  ad: Pick<Ad, "brand_slug" | "ad_id" | "posters" | "videos">
): Promise<{ deleted: number; error: string | null }> {
  if (!isR2Configured()) throw new StorageNotConfiguredError();
  if (!isSafeAdKey(ad.brand_slug, ad.ad_id)) {
    return { deleted: 0, error: "Invalid ad media path" };
  }

  const prefix = adMediaPrefix(ad.brand_slug, ad.ad_id);
  const keys = new Set(blobKeysForAd(ad));
  let listError: string | null = null;

  try {
    for (const key of await listKeys(prefix)) keys.add(key);
  } catch (err) {
    listError = s3ErrorMessage(err);
    console.error("ad media list failed", prefix, listError);
  }

  const pathnames = [...keys];
  if (pathnames.length === 0) {
    return { deleted: 0, error: listError };
  }

  const { deleted, failures } = await deleteKeys(pathnames);
  const error = [listError, failures.length ? failures.join("; ") : null]
    .filter(Boolean)
    .join("; ");
  return { deleted, error: error || null };
}
