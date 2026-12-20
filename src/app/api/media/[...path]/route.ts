import { Readable } from "node:stream";
import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { cookies } from "next/headers";
import { isValidSession, SESSION_COOKIE } from "@/lib/auth";
import { MEDIA_CACHE_CONTROL } from "@/lib/mediaCache";
import {
  contentTypeForKey,
  getR2Bucket,
  getR2Client,
  isR2Configured,
  isR2InvalidRange,
  isR2NotFound,
  logR2NotConfigured,
  s3ErrorMessage,
  StorageNotConfiguredError,
} from "@/lib/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** R2 for this bucket is near Sydney. iad1 showed up as syd1::iad1 and dropped transfers. */
export const preferredRegion = "syd1";
/** Hobby maximum. Playback uses Range, so each invocation stays a short chunk. */
export const maxDuration = 60;

type Ctx = { params: Promise<{ path: string[] }> };

function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function locked() {
  return plain("Viewer locked: set VIEWER_PASSWORD env var.", 503);
}

async function authorize(): Promise<Response | null> {
  const password = process.env.VIEWER_PASSWORD;
  if (!password) {
    if (process.env.NODE_ENV === "production") return locked();
    return null;
  }
  const jar = await cookies();
  if (!isValidSession(jar.get(SESSION_COOKIE)?.value, password)) {
    return plain("Unauthorized", 401);
  }
  return null;
}

/**
 * Object key for `/media/{brand}/{adId}/poster.jpg` is `{brand}/{adId}/poster.jpg`
 * — the path relative to `public/media`, matching scripts/upload-media.mjs.
 */
function objectKey(segments: string[] | undefined): string | null {
  if (!segments?.length) return null;
  const clean: string[] = [];
  for (const raw of segments) {
    let seg = raw;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (
      !seg ||
      seg === "." ||
      seg === ".." ||
      seg.includes("/") ||
      seg.includes("\\") ||
      seg.includes("\0")
    ) {
      return null;
    }
    clean.push(seg);
  }
  return clean.join("/");
}

function notConfigured(): Response {
  logR2NotConfigured();
  return plain("Media store is not configured.", 503);
}

function mediaHeaders(opts: {
  contentType: string;
  contentLength?: number;
  contentRange?: string;
  etag?: string;
  acceptRanges?: string;
}) {
  const headers = new Headers();
  headers.set("Content-Type", opts.contentType || "application/octet-stream");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", MEDIA_CACHE_CONTROL);
  // A 206 must not be stored as if it were the whole object.
  const shared = opts.contentRange ? "no-store" : MEDIA_CACHE_CONTROL;
  headers.set("CDN-Cache-Control", shared);
  headers.set("Vercel-CDN-Cache-Control", shared);
  headers.set("Accept-Ranges", opts.acceptRanges || "bytes");
  headers.append("Vary", "Range");
  if (opts.contentRange) headers.set("Content-Range", opts.contentRange);
  if (opts.contentLength != null && Number.isFinite(opts.contentLength)) {
    headers.set("Content-Length", String(opts.contentLength));
  }
  if (opts.etag) headers.set("ETag", opts.etag);
  return headers;
}

function asWebStream(body: unknown): ReadableStream | null {
  if (!body || typeof body !== "object") return null;
  const candidate = body as {
    transformToWebStream?: () => ReadableStream;
    pipe?: Readable["pipe"];
  };
  if (typeof candidate.transformToWebStream === "function") {
    return candidate.transformToWebStream();
  }
  if (typeof candidate.pipe === "function") {
    return Readable.toWeb(candidate as Readable) as ReadableStream;
  }
  return null;
}

export async function GET(request: Request, ctx: Ctx) {
  const denied = await authorize();
  if (denied) return denied;

  if (!isR2Configured()) return notConfigured();

  const { path } = await ctx.params;
  const key = objectKey(path);
  if (!key) return plain("Bad path", 400);

  const range = request.headers.get("range");
  try {
    const result = await getR2Client().send(
      new GetObjectCommand({
        Bucket: getR2Bucket(),
        Key: key,
        Range: range || undefined,
      })
    );
    const stream = asWebStream(result.Body);
    if (!stream) {
      console.error("r2 get failed", key, "response body is not a stream");
      return plain("Media unavailable", 502);
    }

    const contentRange = result.ContentRange;
    return new Response(stream, {
      status: contentRange ? 206 : 200,
      headers: mediaHeaders({
        contentType: contentTypeForKey(key, result.ContentType),
        contentLength: result.ContentLength,
        contentRange,
        etag: result.ETag,
        acceptRanges: result.AcceptRanges,
      }),
    });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return notConfigured();
    if (isR2NotFound(err)) return plain("Not found", 404);
    if (isR2InvalidRange(err)) return plain("Range not satisfiable", 416);
    console.error("r2 get failed", key, s3ErrorMessage(err));
    return plain("Media unavailable", 502);
  }
}

export async function HEAD(_request: Request, ctx: Ctx) {
  const denied = await authorize();
  if (denied) return denied;

  if (!isR2Configured()) return notConfigured();

  const { path } = await ctx.params;
  const key = objectKey(path);
  if (!key) return plain("Bad path", 400);

  try {
    const meta = await getR2Client().send(
      new HeadObjectCommand({
        Bucket: getR2Bucket(),
        Key: key,
      })
    );
    return new Response(null, {
      status: 200,
      headers: mediaHeaders({
        contentType: contentTypeForKey(key, meta.ContentType),
        contentLength: meta.ContentLength,
        etag: meta.ETag,
        acceptRanges: meta.AcceptRanges,
      }),
    });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return notConfigured();
    if (isR2NotFound(err)) return plain("Not found", 404);
    console.error("r2 head failed", key, s3ErrorMessage(err));
    return plain("Media unavailable", 502);
  }
}
