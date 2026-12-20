import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import {
  ADROP_QUEUE_PATH,
  applyAdropOps,
  parseAdropQueue,
  serializeAdropQueue,
  type AdropItem,
  type AdropOp,
  type AdropReport,
} from "./adropQueue";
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

export type AdropSource = "primary" | "missing" | "corrupt";

export type AdropSnapshot = {
  items: AdropItem[];
  etag: string | null;
  source: AdropSource;
};

type ObjectBody = {
  text: string | null;
  etag: string | null;
  missing: boolean;
};

async function readObject(): Promise<ObjectBody> {
  try {
    const result = await getR2Client().send(
      new GetObjectCommand({ Bucket: getR2Bucket(), Key: ADROP_QUEUE_PATH })
    );
    return {
      text: await sdkBodyText(result.Body),
      etag: result.ETag || null,
      missing: false,
    };
  } catch (err) {
    if (isR2NotFound(err)) return { text: null, etag: null, missing: true };
    throw err;
  }
}

async function writeObject(
  body: string,
  precondition: { etag: string | null; missing: boolean }
): Promise<void> {
  await getR2Client().send(
    new PutObjectCommand({
      Bucket: getR2Bucket(),
      Key: ADROP_QUEUE_PATH,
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

/** Missing object is an empty queue. A broken object is left untouched. */
export async function readAdropSnapshot(): Promise<AdropSnapshot> {
  if (!isR2Configured()) return { items: [], etag: null, source: "missing" };
  try {
    const object = await readObject();
    if (object.missing) return { items: [], etag: null, source: "missing" };
    if (object.text == null) return { items: [], etag: object.etag, source: "corrupt" };
    const items = parseAdropQueue(object.text);
    if (!items) {
      console.error("adrop queue is corrupt");
      return { items: [], etag: object.etag, source: "corrupt" };
    }
    return { items, etag: object.etag, source: "primary" };
  } catch (err) {
    console.error("adrop queue unreadable", s3ErrorMessage(err));
    return { items: [], etag: null, source: "corrupt" };
  }
}

export class AdropQueueCorruptError extends Error {
  constructor() {
    super("AD DROP queue is unreadable. It was not overwritten.");
    this.name = "AdropQueueCorruptError";
  }
}

/**
 * One read-modify-write. A 412 re-reads and re-applies, up to three tries.
 * A corrupt object refuses the write.
 */
export async function applyAdropBatch(
  ops: AdropOp[],
  nowMs: number = Date.now()
): Promise<{ items: AdropItem[]; reported: AdropReport[] }> {
  if (!isR2Configured()) throw new StorageNotConfiguredError();
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const current = await readAdropSnapshot();
    if (current.source === "corrupt") throw new AdropQueueCorruptError();
    const next = applyAdropOps(current.items, ops, nowMs);
    if (!next.changed) return { items: current.items, reported: next.reported };
    try {
      await writeObject(serializeAdropQueue(next.items), {
        etag: current.etag,
        missing: current.source === "missing" || !current.etag,
      });
      return { items: next.items, reported: next.reported };
    } catch (err) {
      if (attempt === maxAttempts - 1 || !isR2Conflict(err)) throw err;
    }
  }
  throw new Error("Could not update the AD DROP queue");
}
