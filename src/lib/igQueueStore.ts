import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import {
  IG_QUEUE_PATH,
  applyIgOps,
  parseIgQueue,
  serializeIgQueue,
  type IgQueueItem,
  type IgQueueOp,
  type IgQueueState,
  type IgQueueStatus,
} from "./igQueue";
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

export type IgQueueSourceState = "primary" | "missing" | "corrupt";

export type IgQueueSnapshot = IgQueueState & {
  etag: string | null;
  source: IgQueueSourceState;
};

type ObjectBody = {
  text: string | null;
  etag: string | null;
  missing: boolean;
};

async function readObject(): Promise<ObjectBody> {
  try {
    const result = await getR2Client().send(
      new GetObjectCommand({ Bucket: getR2Bucket(), Key: IG_QUEUE_PATH })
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
      Key: IG_QUEUE_PATH,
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
export async function readIgQueueSnapshot(): Promise<IgQueueSnapshot> {
  if (!isR2Configured()) return { items: [], hidden: [], etag: null, source: "missing" };
  try {
    const object = await readObject();
    if (object.missing) return { items: [], hidden: [], etag: null, source: "missing" };
    if (object.text == null) return { items: [], hidden: [], etag: object.etag, source: "corrupt" };
    const parsed = parseIgQueue(object.text);
    if (!parsed) {
      console.error("ig queue is corrupt");
      return { items: [], hidden: [], etag: object.etag, source: "corrupt" };
    }
    return { ...parsed, etag: object.etag, source: "primary" };
  } catch (err) {
    console.error("ig queue unreadable", s3ErrorMessage(err));
    return { items: [], hidden: [], etag: null, source: "corrupt" };
  }
}

export class IgQueueCorruptError extends Error {
  constructor() {
    super("Instagram queue is unreadable. It was not overwritten.");
    this.name = "IgQueueCorruptError";
  }
}

export class IgQueueValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IgQueueValidationError";
  }
}

export type IgQueueWrite = {
  items: IgQueueItem[];
  hidden: string[];
  status: IgQueueStatus;
  item: IgQueueItem | null;
};

/**
 * One read-modify-write. A 412 re-reads and re-applies, up to three tries.
 * A corrupt object refuses the write.
 */
export async function applyIgQueueOp(op: IgQueueOp, nowMs: number = Date.now()): Promise<IgQueueWrite> {
  if (!isR2Configured()) throw new StorageNotConfiguredError();
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const current = await readIgQueueSnapshot();
    if (current.source === "corrupt") throw new IgQueueCorruptError();
    const next = applyIgOps(current, [op], nowMs);
    if (!next.ok) throw new IgQueueValidationError(next.error);
    if (!next.changed) {
      return { items: current.items, hidden: current.hidden, status: next.status, item: next.item };
    }
    try {
      await writeObject(serializeIgQueue(next), {
        etag: current.etag,
        missing: current.source === "missing" || !current.etag,
      });
      return { items: next.items, hidden: next.hidden, status: next.status, item: next.item };
    } catch (err) {
      if (attempt === maxAttempts - 1 || !isR2Conflict(err)) throw err;
    }
  }
  throw new Error("Could not update the Instagram queue");
}
