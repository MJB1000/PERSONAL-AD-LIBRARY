import { NextResponse } from "next/server";
import { IG_ID, IG_NOTE_MAX, type IgQueueOp, type IgQueueSource } from "@/lib/igQueue";
import { resolveIgShare } from "@/lib/igShareResolve";
import { parseIgUrl } from "@/lib/igUrl";
import {
  IgQueueCorruptError,
  IgQueueValidationError,
  applyIgQueueOp,
} from "@/lib/igQueueStore";
import {
  isR2Configured,
  logR2NotConfigured,
  StorageNotConfiguredError,
} from "@/lib/r2";
import { authorizeViewer } from "@/lib/viewerApiAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function isViewerSource(value: unknown): value is Extract<IgQueueSource, "paste" | "android"> {
  return value === "paste" || value === "android";
}

export async function POST(request: Request) {
  const denied = await authorizeViewer();
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid body" }, 400);
  }
  if (!body || typeof body !== "object") return json({ error: "Invalid body" }, 400);
  const record = body as Record<string, unknown>;
  const action = record.action;

  let op: IgQueueOp;
  if (action === "add") {
    const source = record.source == null ? "paste" : record.source;
    if (!isViewerSource(source)) return json({ error: "Invalid source" }, 400);
    if (record.url != null && typeof record.url !== "string") return json({ error: "Invalid body" }, 400);
    if (record.text != null && typeof record.text !== "string") return json({ error: "Invalid body" }, 400);
    if (record.note != null && typeof record.note !== "string") return json({ error: "Invalid note" }, 400);
    if (typeof record.note === "string" && record.note.trim().length > IG_NOTE_MAX) {
      return json({ error: "Note is too long" }, 400);
    }
    let url = typeof record.url === "string" ? record.url : undefined;
    const text = typeof record.text === "string" ? record.text : undefined;
    const raw = url && url.trim() ? url : text ?? "";
    const found = parseIgUrl(raw);
    if (found?.kind === "share") {
      const resolved = await resolveIgShare(found.url);
      if (resolved?.shortcode && resolved.kind !== "share") url = resolved.url;
    }
    op = {
      action: "add",
      url,
      text,
      note: typeof record.note === "string" ? record.note : undefined,
      source,
    };
  } else if (action === "remove") {
    if (typeof record.id !== "string" || !IG_ID.test(record.id)) return json({ error: "Invalid id" }, 400);
    op = { action: "remove", id: record.id };
  } else if (action === "note") {
    if (typeof record.id !== "string" || !IG_ID.test(record.id)) return json({ error: "Invalid id" }, 400);
    if (record.note != null && typeof record.note !== "string") return json({ error: "Invalid note" }, 400);
    if (typeof record.note === "string" && record.note.trim().length > IG_NOTE_MAX) {
      return json({ error: "Note is too long" }, 400);
    }
    if (record.url != null && typeof record.url !== "string") return json({ error: "Invalid body" }, 400);
    op = {
      action: "note",
      id: record.id,
      note: typeof record.note === "string" ? record.note : "",
      url: typeof record.url === "string" ? record.url : undefined,
    };
  } else {
    return json({ error: "Invalid action" }, 400);
  }

  if (!isR2Configured()) {
    logR2NotConfigured();
    return json({ error: "Media store is not configured." }, 503);
  }

  try {
    const result = await applyIgQueueOp(op);
    return json({
      item: result.item,
      status: result.status,
      items_count: result.items.length,
    });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return json({ error: err.message }, 503);
    if (err instanceof IgQueueCorruptError) return json({ error: err.message, source: "corrupt" }, 409);
    if (err instanceof IgQueueValidationError) return json({ error: err.message }, 400);
    console.error("ig queue failed", err instanceof Error ? err.message : "error");
    return json({ error: "Could not update the Instagram queue." }, 502);
  }
}
