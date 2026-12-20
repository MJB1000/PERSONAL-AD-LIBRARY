import { NextResponse } from "next/server";
import { IG_NOTE_MAX } from "@/lib/igQueue";
import { resolveIgShare } from "@/lib/igShareResolve";
import { parseIgUrl } from "@/lib/igUrl";
import {
  IgQueueCorruptError,
  IgQueueValidationError,
  applyIgQueueOp,
} from "@/lib/igQueueStore";
import {
  clientIp,
  configuredShareToken,
  extractShareToken,
  recordShareFailure,
  shareFailureLimited,
  shareTokenAccepted,
} from "@/lib/igShareAuth";
import {
  isR2Configured,
  logR2NotConfigured,
  StorageNotConfiguredError,
} from "@/lib/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

const MAX_BODY = 16 * 1024;

function json(body: unknown, status = 200, extra?: HeadersInit) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...extra },
  });
}

type ShareFields = {
  url?: string;
  text?: string;
  note?: string;
  token?: string;
};

function field(value: unknown): string | undefined | "bad" {
  if (value == null) return undefined;
  if (typeof value !== "string") return "bad";
  return value;
}

function fieldsFromRecord(record: Record<string, unknown>): ShareFields | "bad" {
  const url = field(record.url);
  const text = field(record.text);
  const note = field(record.note);
  const token = field(record.token);
  if (url === "bad" || text === "bad" || note === "bad" || token === "bad") return "bad";
  return { url, text, note, token };
}

async function readFields(request: Request): Promise<ShareFields | "too-big" | "invalid"> {
  const declared = request.headers.get("content-length");
  if (declared && Number.isFinite(Number(declared)) && Number(declared) > MAX_BODY) return "too-big";

  const type = (request.headers.get("content-type") || "").toLowerCase();
  if (type.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return "invalid";
    }
    const record: Record<string, unknown> = {};
    for (const key of ["url", "text", "note", "token"]) {
      const value = form.get(key);
      if (typeof value === "string") record[key] = value;
      else if (value != null) return "invalid";
    }
    const packed = Object.values(record).join("");
    if (packed.length > MAX_BODY) return "too-big";
    const fields = fieldsFromRecord(record);
    return fields === "bad" ? "invalid" : fields;
  }

  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY) return "too-big";
  const raw = new TextDecoder().decode(buf);

  if (type.includes("application/json")) {
    try {
      const data = JSON.parse(raw) as unknown;
      if (!data || typeof data !== "object" || Array.isArray(data)) return "invalid";
      const fields = fieldsFromRecord(data as Record<string, unknown>);
      return fields === "bad" ? "invalid" : fields;
    } catch {
      return "invalid";
    }
  }

  if (type.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(raw);
    return {
      url: params.get("url") ?? undefined,
      text: params.get("text") ?? undefined,
      note: params.get("note") ?? undefined,
      token: params.get("token") ?? undefined,
    };
  }

  return { text: raw };
}

function located(fields: ShareFields) {
  if (fields.url && fields.url.trim()) return parseIgUrl(fields.url);
  if (fields.text && fields.text.trim()) return parseIgUrl(fields.text);
  if (fields.note && fields.note.trim()) return parseIgUrl(fields.note);
  return null;
}

export function GET() {
  return json({ error: "Method not allowed" }, 405, { Allow: "POST" });
}

export async function POST(request: Request) {
  const fields = await readFields(request);
  if (fields === "too-big") return json({ error: "Body is too large" }, 413);
  if (fields === "invalid") return json({ error: "Invalid body" }, 400);

  const expected = configuredShareToken();
  if (!expected) return json({ error: "Sharing is not set up yet." }, 503);

  const provided = extractShareToken(request, fields);
  if (!shareTokenAccepted(provided, expected)) {
    const count = recordShareFailure(clientIp(request));
    if (shareFailureLimited(count)) return json({ error: "Too many attempts. Try again later." }, 429);
    return json({ error: "Unauthorized" }, 401);
  }

  const found = located(fields);
  if (!found) return json({ error: "No Instagram post or reel link found." }, 400);
  let parsed = found;
  if (found.kind === "share") {
    const resolved = await resolveIgShare(found.url);
    if (resolved?.shortcode && resolved.kind !== "share") parsed = resolved;
  }
  if (fields.note != null && fields.note.trim().length > IG_NOTE_MAX) {
    return json({ error: "Note is too long" }, 400);
  }

  if (!isR2Configured()) {
    logR2NotConfigured();
    return json({ error: "Media store is not configured." }, 503);
  }

  try {
    const result = await applyIgQueueOp({
      action: "add",
      url: parsed.url,
      note: fields.note,
      source: "shortcut",
    });
    return json({
      ok: true,
      id: result.item?.id ?? parsed.id,
      status: result.status === "queued" ? "queued" : "updated",
      message: result.status === "queued" ? "Saved to Ad Archive" : "Updated note in Ad Archive",
    });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return json({ error: "Media store is not configured." }, 503);
    if (err instanceof IgQueueCorruptError) return json({ error: err.message, source: "corrupt" }, 409);
    if (err instanceof IgQueueValidationError) return json({ error: err.message }, 400);
    console.error("ig share failed", err instanceof Error ? err.message : "error");
    return json({ error: "Could not save, try again" }, 502);
  }
}
