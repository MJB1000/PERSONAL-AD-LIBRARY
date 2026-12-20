import { NextResponse } from "next/server";
import { AdropQueueCorruptError, applyAdropBatch, readAdropSnapshot } from "@/lib/adropQueueStore";
import { ADROP_NOTE_MAX } from "@/lib/adropQueue";
import { readAdsCatalog } from "@/lib/data";
import { filterRemovedAds, isSafeAdKey } from "@/lib/removals";
import { readRemovedAds } from "@/lib/removedAdsStore";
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

export async function GET() {
  const denied = await authorizeViewer();
  if (denied) return denied;
  const snapshot = await readAdropSnapshot();
  return json({ items: snapshot.items, source: snapshot.source });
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
  const action = (body as { action?: unknown }).action;
  const adId = (body as { ad_id?: unknown }).ad_id;
  if (action !== "queue" && action !== "unqueue") return json({ error: "Invalid action" }, 400);
  if (typeof adId !== "string" || !isSafeAdKey("x", adId)) return json({ error: "Invalid ad" }, 400);

  const brandSlug = (body as { brand_slug?: unknown }).brand_slug;
  const note = (body as { note?: unknown }).note;
  if (action === "queue") {
    if (typeof brandSlug !== "string" || !isSafeAdKey(brandSlug, adId)) {
      return json({ error: "Invalid ad" }, 400);
    }
    if (note != null && typeof note !== "string") return json({ error: "Invalid note" }, 400);
    if (typeof note === "string" && note.trim().length > ADROP_NOTE_MAX) {
      return json({ error: "Note is too long" }, 400);
    }
  }

  if (!isR2Configured()) {
    logR2NotConfigured();
    return json({ error: "Media store is not configured." }, 503);
  }

  try {
    const [catalog, removed] = await Promise.all([readAdsCatalog(), readRemovedAds()]);
    const ad = filterRemovedAds(catalog, removed).find(
      (item) => item.ad_id === adId && (action === "unqueue" || item.brand_slug === brandSlug)
    );
    if (!ad) return json({ error: "Ad not found" }, 404);

    const result = await applyAdropBatch(
      action === "queue"
        ? [
            {
              action: "queue",
              ad_id: ad.ad_id,
              brand: ad.brand_slug,
              brand_name: ad.page_name,
              note: typeof note === "string" ? note : "",
            },
          ]
        : [{ action: "unqueue", ad_id: ad.ad_id }]
    );
    return json({ items: result.items, reported: result.reported });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return json({ error: err.message }, 503);
    if (err instanceof AdropQueueCorruptError) {
      return json({ error: err.message, source: "corrupt" }, 409);
    }
    console.error("adrop queue failed", err instanceof Error ? err.message : err);
    return json({ error: "Could not update the AD DROP queue." }, 502);
  }
}
