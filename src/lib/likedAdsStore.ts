import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import {
  LIKED_BACKUP_PATH,
  LIKED_BLOB_PATH,
  applyLikeOps,
  parseLikedFile,
  serializeLikedFile,
  type LikeOp,
  type LikeSource,
  type LikedAd,
} from "./likes";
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

export type LikedSnapshot = {
  items: LikedAd[];
  etag: string | null;
  source: LikeSource;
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
      CacheControl: "no-store",
      ...(precondition.etag
        ? { IfMatch: quotedEtag(precondition.etag) }
        : precondition.missing
          ? { IfNoneMatch: "*" }
          : {}),
    })
  );
}

async function writeBackup(body: string): Promise<void> {
  try {
    await getR2Client().send(
      new PutObjectCommand({
        Bucket: getR2Bucket(),
        Key: LIKED_BACKUP_PATH,
        Body: body,
        ContentType: "application/json",
        CacheControl: "no-store",
      })
    );
  } catch (err) {
    console.error("liked backup write failed", s3ErrorMessage(err));
  }
}

/**
 * Read the liked list.
 * Missing or unreadable primary falls back to the backup.
 * Unreadable everything returns source "corrupt" and does not wipe the object.
 */
/**
 * Read `_viewer/liked.json` without repairing or writing either copy.
 * A missing object still counts as a completed read.
 */
export async function probeLikedList(): Promise<boolean> {
  if (!isR2Configured()) return false;
  try {
    const primary = await readObject(LIKED_BLOB_PATH);
    if (primary.missing) return true;
    if (primary.text == null) return false;
    return parseLikedFile(primary.text) != null;
  } catch (err) {
    console.error("liked list unreadable", s3ErrorMessage(err));
    return false;
  }
}

export async function readLikedSnapshot(): Promise<LikedSnapshot> {
  if (!isR2Configured()) return { items: [], etag: null, source: "missing" };

  let primary: ObjectBody;
  try {
    primary = await readObject(LIKED_BLOB_PATH);
  } catch (err) {
    console.error("liked list unreadable", s3ErrorMessage(err));
    return readBackupOrCorrupt();
  }

  if (!primary.missing && primary.text != null) {
    const items = parseLikedFile(primary.text);
    if (items) return { items, etag: primary.etag, source: "primary" };
    console.error("liked list is corrupt; trying the backup copy");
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

async function readBackupOrCorrupt(): Promise<LikedSnapshot> {
  try {
    const backup = await readBackupItems();
    if (backup) return { items: backup.items, etag: null, source: "backup" };
  } catch (err) {
    console.error("liked backup unreadable", s3ErrorMessage(err));
  }
  return { items: [], etag: null, source: "corrupt" };
}

async function readBackupItems(): Promise<{ items: LikedAd[]; raw: string } | null> {
  let backup: ObjectBody;
  try {
    backup = await readObject(LIKED_BACKUP_PATH);
  } catch (err) {
    console.error("liked backup unreadable", s3ErrorMessage(err));
    return null;
  }
  if (backup.missing || backup.text == null) return null;
  const items = parseLikedFile(backup.text);
  if (!items) return null;
  return { items, raw: serializeLikedFile(items) };
}

async function repairPrimary(
  raw: string,
  etag: string | null,
  missing: boolean
): Promise<void> {
  try {
    await writeObject(LIKED_BLOB_PATH, raw, { etag, missing });
  } catch (err) {
    if (!isR2Conflict(err)) {
      console.error("liked primary repair failed", s3ErrorMessage(err));
    }
  }
}

export class LikedListCorruptError extends Error {
  constructor() {
    super("Liked list is unreadable. It was not overwritten.");
    this.name = "LikedListCorruptError";
  }
}

/**
 * One read-modify-write for a whole batch of likes and unlikes.
 * An unchanged batch does not write. A corrupt primary is left untouched.
 */
export async function applyLikedBatch(
  ops: LikeOp[],
  nowMs: number = Date.now()
): Promise<LikedAd[]> {
  if (!isR2Configured()) throw new StorageNotConfiguredError();
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const current = await readLikedSnapshot();
    if (current.source === "corrupt") throw new LikedListCorruptError();
    const next = applyLikeOps(current.items, ops, nowMs);
    if (!next.changed) return current.items;
    const body = serializeLikedFile(next.liked);
    try {
      await writeObject(LIKED_BLOB_PATH, body, {
        etag: current.etag,
        missing: !current.etag,
      });
      await writeBackup(body);
      return next.liked;
    } catch (err) {
      if (attempt === maxAttempts - 1 || !isR2Conflict(err)) throw err;
    }
  }
  throw new Error("Could not update the liked list");
}
