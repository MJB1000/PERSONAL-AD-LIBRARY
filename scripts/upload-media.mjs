#!/usr/bin/env node
/**
 * Upload a local public/media tree to the private Cloudflare R2 bucket.
 *
 * Object key = path relative to public/media (no "media/" prefix):
 *   public/media/trademutt/<adId>/poster.jpg → trademutt/<adId>/poster.jpg
 *   public/media/trademutt/<adId>/video.mp4  → trademutt/<adId>/video.mp4
 *
 * From the repo root, with R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
 * R2_SECRET_ACCESS_KEY, and R2_BUCKET in the environment or an env file:
 *
 *   node scripts/upload-media.mjs --env-file .env.local
 *
 * Names already set in process.env are kept. The env file only fills gaps.
 * Optional positional argument overrides the local directory (default
 * public/media). README.md in that directory is skipped.
 *
 * Objects that already exist with the same size are skipped. Four files
 * upload at a time. Files larger than 5 MB use multipart. Before any upload,
 * current bucket size plus the new bytes is checked against 9 GB
 * (9 × 1024^3). Pass --max-gb to override that cap.
 */
import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { createReadStream, readFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const R2_ENV_VARS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
];

const FILE_CONCURRENCY = 4;
const PART_SIZE = 5 * 1024 * 1024;
const DEFAULT_MAX_GB = 9;
const GIB = 1024 ** 3;
const SKIP = new Set(["README.md"]);

const CONTENT_TYPES = {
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

function fail(message) {
  console.error(message);
  process.exit(1);
}

function printHelp() {
  console.log(`Upload public/media to the private Cloudflare R2 bucket.

Usage:
  node scripts/upload-media.mjs [--env-file <path>] [--max-gb <n>] [media-dir]

Environment (process.env, or --env-file for any name not already set):
  R2_ACCOUNT_ID
  R2_ACCESS_KEY_ID
  R2_SECRET_ACCESS_KEY
  R2_BUCKET

Skips objects that already exist with the same size. Uploads ${FILE_CONCURRENCY} files
at a time and uses multipart for files larger than 5 MB. Refuses to upload
when the bucket's current size plus the new bytes would exceed ${DEFAULT_MAX_GB} GB
(${DEFAULT_MAX_GB} × 1024^3 bytes). Override that cap with --max-gb.

Example (from a checkout that contains public/media):
  node scripts/upload-media.mjs --env-file .env.local
`);
}

function parseArgs(argv) {
  const out = { envFile: null, maxGb: DEFAULT_MAX_GB, dir: "public/media" };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    } else if (arg === "--env-file") {
      const value = argv[++i];
      if (!value) fail("--env-file requires a path");
      out.envFile = value;
    } else if (arg.startsWith("--env-file=")) {
      out.envFile = arg.slice("--env-file=".length);
      if (!out.envFile) fail("--env-file requires a path");
    } else if (arg === "--max-gb") {
      const value = argv[++i];
      if (value == null) fail("--max-gb requires a positive number");
      out.maxGb = Number(value);
    } else if (arg.startsWith("--max-gb=")) {
      out.maxGb = Number(arg.slice("--max-gb=".length));
    } else if (arg.startsWith("-")) {
      fail(`Unknown option ${arg}. Run with --help for usage.`);
    } else {
      positionals.push(arg);
    }
  }
  if (positionals.length > 1) {
    fail("Pass at most one media directory. Run with --help for usage.");
  }
  if (positionals.length === 1) out.dir = positionals[0];
  if (!Number.isFinite(out.maxGb) || out.maxGb <= 0) {
    fail("--max-gb must be a positive number of gigabytes (1024^3 bytes).");
  }
  return out;
}

function loadEnvFile(filePath) {
  let text;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (err) {
    const code = err && err.code;
    if (code === "ENOENT") fail(`Env file not found: ${filePath}`);
    fail(`Could not read env file ${filePath}: ${err instanceof Error ? err.message : err}`);
  }
  for (const rawLine of text.split("\n")) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice("export ".length).trim();
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] == null || process.env[key] === "") {
      process.env[key] = value;
    }
  }
}

function readConfig() {
  const missing = R2_ENV_VARS.filter((name) => !process.env[name]?.trim());
  if (missing.length) {
    fail(
      `R2 storage is not configured. Set ${missing.join(", ")}.\n` +
        "Example: node scripts/upload-media.mjs --env-file .env.local"
    );
  }
  return {
    accountId: process.env.R2_ACCOUNT_ID.trim(),
    accessKeyId: process.env.R2_ACCESS_KEY_ID.trim(),
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY.trim(),
    bucket: process.env.R2_BUCKET.trim(),
  };
}

function contentTypeForKey(key) {
  const slash = key.lastIndexOf("/");
  const name = slash >= 0 ? key.slice(slash + 1) : key;
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
  return CONTENT_TYPES[ext] || "application/octet-stream";
}

function formatBytes(n) {
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= GIB) return `${sign}${(abs / GIB).toFixed(2)} GB`;
  if (abs >= 1024 ** 2) return `${sign}${(abs / 1024 ** 2).toFixed(2)} MB`;
  return `${sign}${abs} bytes`;
}

async function walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === "ENOENT") {
      fail(
        `No directory at ${dir}. Place creatives in public/media/{brand}/{adId}/ and rerun.`
      );
    }
    throw err;
  }
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(abs)));
    else if (entry.isFile() && !SKIP.has(entry.name)) files.push(abs);
  }
  return files;
}

/**
 * Net bytes the upload would add. Same-size objects contribute 0.
 * A replacement contributes localSize - remoteSize (negative when shrinking).
 */
export function planUploads(files, remoteSizes) {
  let plannedNew = 0;
  const actions = [];
  for (const file of files) {
    const remote = remoteSizes.get(file.key);
    if (remote === file.size) {
      actions.push({ ...file, action: "skip" });
      continue;
    }
    actions.push({ ...file, action: "upload" });
    plannedNew += file.size - (remote ?? 0);
  }
  return { plannedNew, actions };
}

async function measureBucket(client, bucket) {
  const sizes = new Map();
  let ContinuationToken;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        ContinuationToken,
        MaxKeys: 1000,
      })
    );
    for (const object of page.Contents ?? []) {
      if (!object.Key) continue;
      if (object.Size == null) {
        throw new Error(
          `Object ${object.Key} has no size; cannot check the storage limit.`
        );
      }
      sizes.set(object.Key, object.Size);
    }
    if (page.IsTruncated && !page.NextContinuationToken) {
      throw new Error(
        "Bucket listing was truncated without a continuation token, so the size cap cannot be checked."
      );
    }
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);

  let total = 0;
  for (const size of sizes.values()) total += size;
  return { total, sizes };
}

function createClient(config) {
  return new S3Client({
    region: "auto",
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.envFile) loadEnvFile(path.resolve(args.envFile));
  const config = readConfig();

  const mediaRoot = path.resolve(args.dir);
  const absoluteFiles = await walk(mediaRoot);
  if (absoluteFiles.length === 0) {
    fail(`No media files under ${mediaRoot}. Nothing was uploaded.`);
  }

  const files = [];
  for (const abs of absoluteFiles) {
    const info = await stat(abs);
    files.push({
      abs,
      key: path.relative(mediaRoot, abs).split(path.sep).join("/"),
      size: info.size,
    });
  }

  const client = createClient(config);
  let measured;
  try {
    measured = await measureBucket(client, config.bucket);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    fail(
      `Could not measure the R2 bucket before upload: ${message}\nNo files were uploaded.`
    );
  }

  const { plannedNew, actions } = planUploads(files, measured.sizes);
  const projected = measured.total + plannedNew;
  const limitBytes = args.maxGb * GIB;

  console.log(
    `bucket ${formatBytes(measured.total)}, new ${formatBytes(plannedNew)}, projected ${formatBytes(projected)}, limit ${formatBytes(limitBytes)}`
  );

  if (projected > limitBytes) {
    fail(
      `Refusing to upload: projected bucket size ${formatBytes(projected)} (${projected} bytes) would exceed the ${args.maxGb} GB limit ` +
        `(current ${formatBytes(measured.total)} + ${formatBytes(plannedNew)} new). ` +
        `R2's free tier is 10 GB. No files were uploaded. Pass --max-gb <n> only if exceeding the free tier is intended.`
    );
  }

  const skipped = actions.filter((file) => file.action === "skip");
  const queue = actions.filter((file) => file.action === "upload");
  for (const file of skipped) {
    console.log(`skipped ${file.key} (${file.size} bytes, same size)`);
  }

  let cursor = 0;
  let uploaded = 0;
  let failed = 0;
  let uploadedBytes = 0;

  async function worker() {
    while (cursor < queue.length) {
      const file = queue[cursor++];
      const body = createReadStream(file.abs);
      try {
        await new Upload({
          client,
          queueSize: FILE_CONCURRENCY,
          partSize: PART_SIZE,
          leavePartsOnError: false,
          params: {
            Bucket: config.bucket,
            Key: file.key,
            Body: body,
            ContentLength: file.size,
            ContentType: contentTypeForKey(file.key),
          },
        }).done();
        uploaded += 1;
        uploadedBytes += file.size;
        console.log(`uploaded ${file.key} (${file.size} bytes)`);
      } catch (err) {
        body.destroy();
        failed += 1;
        const message = err instanceof Error ? err.message : String(err);
        console.error(`failed ${file.key}: ${message}`);
      }
    }
  }

  if (queue.length > 0) {
    await Promise.all(
      Array.from({ length: Math.min(FILE_CONCURRENCY, queue.length) }, () =>
        worker()
      )
    );
  }

  console.log(
    `done: ${uploaded} uploaded, ${skipped.length} skipped, ${failed} failed, ${uploadedBytes} bytes`
  );
  if (failed) process.exit(1);
}

const invokedDirectly =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
