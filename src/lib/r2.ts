import {
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";

/**
 * Private Cloudflare R2 bucket, via the S3-compatible API.
 * Object keys match the old Blob pathnames: `{brand}/{adId}/{file}`
 * and `_viewer/removed-ads.json`.
 *
 * All four variables are required. None are hardcoded.
 */
export const R2_ENV_VARS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
] as const;

export class StorageNotConfiguredError extends Error {
  constructor() {
    super("Media store is not configured.");
    this.name = "StorageNotConfiguredError";
  }
}

export type R2Config = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
};

export function missingR2Env(): string[] {
  return R2_ENV_VARS.filter((name) => !process.env[name]?.trim());
}

export function readR2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.R2_BUCKET?.trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket };
}

export function isR2Configured(): boolean {
  return readR2Config() !== null;
}

/** Server log for a 5xx caused by missing R2 configuration. Never prints values. */
export function logR2NotConfigured(): void {
  const missing = missingR2Env();
  console.error(
    missing.length
      ? `R2 storage is not configured. Missing: ${missing.join(", ")}.`
      : "R2 storage is not configured."
  );
}

let client: S3Client | null = null;
let clientKey = "";

export function getR2Client(): S3Client {
  const config = readR2Config();
  if (!config) throw new StorageNotConfiguredError();
  const key = `${config.accountId}\0${config.accessKeyId}\0${config.secretAccessKey}\0${config.bucket}`;
  if (client && clientKey === key) return client;

  const options: S3ClientConfig = {
    region: "auto",
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    // AWS SDK v3 sends default CRC32 checksums that R2 rejects.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  };
  client = new S3Client(options);
  clientKey = key;
  return client;
}

export function getR2Bucket(): string {
  const config = readR2Config();
  if (!config) throw new StorageNotConfiguredError();
  return config.bucket;
}

export function s3Status(err: unknown): number | undefined {
  if (!err || typeof err !== "object" || !("$metadata" in err)) return undefined;
  const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
  return typeof status === "number" ? status : undefined;
}

export function s3ErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err instanceof Error) return err.name;
  return String(err);
}

/**
 * Read an SDK response body as text.
 * A stream that never ends used to pin the route until the platform killed it,
 * which the client saw as a timeout with an empty body.
 */
export async function sdkBodyText(
  body: unknown,
  timeoutMs = 1500
): Promise<string | null> {
  if (!body || typeof body !== "object") return null;
  const candidate = body as {
    transformToString?: (encoding?: string) => Promise<string>;
  };
  if (typeof candidate.transformToString !== "function") return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      candidate.transformToString("utf8"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("R2 body timed out")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function isR2NotFound(err: unknown): boolean {
  if (s3Status(err) === 404) return true;
  const name = err instanceof Error ? err.name : "";
  return name === "NoSuchKey" || name === "NotFound";
}

export function isR2InvalidRange(err: unknown): boolean {
  if (s3Status(err) === 416) return true;
  const name = err instanceof Error ? err.name : "";
  if (name === "InvalidRange") return true;
  const message = err instanceof Error ? err.message : "";
  return message.includes("416") || /range not satisfiable/i.test(message);
}

export function isR2Conflict(err: unknown): boolean {
  const status = s3Status(err);
  if (status === 412 || status === 409) return true;
  const name = err instanceof Error ? err.name : "";
  if (
    name === "PreconditionFailed" ||
    name === "ConditionalRequestConflict" ||
    name === "Conflict"
  ) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err);
  return /pre-?conditions?|conditional request|already exists|\bconflict\b/i.test(
    message
  );
}

/** S3 If-Match wants a quoted ETag. R2 usually returns one already quoted. */
export function quotedEtag(etag: string): string {
  const trimmed = etag.trim();
  if (trimmed.startsWith("W/") || trimmed.startsWith('"')) return trimmed;
  return `"${trimmed}"`;
}

const EXTENSION_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".json": "application/json",
};

/** Prefer the type stored on the object. Fall back to the key extension. */
export function contentTypeForKey(key: string, stored?: string | null): string {
  const raw = stored?.trim();
  const base = raw?.split(";")[0]?.trim().toLowerCase();
  if (
    base &&
    base !== "application/octet-stream" &&
    base !== "binary/octet-stream"
  ) {
    return raw as string;
  }
  const slash = key.lastIndexOf("/");
  const name = slash >= 0 ? key.slice(slash + 1) : key;
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
  return EXTENSION_TYPES[ext] || raw || "application/octet-stream";
}
