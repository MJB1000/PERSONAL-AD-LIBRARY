import { NextResponse } from "next/server";
import { readAdsCatalog } from "@/lib/data";
import { transcriptFor } from "@/lib/insights";
import { filterRemovedAds, isSafeAdKey } from "@/lib/removals";
import { readRemovedAds } from "@/lib/removedAdsStore";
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

/** Lazy transcript. List payloads never include this text. */
export async function GET(request: Request) {
  const denied = await authorizeViewer();
  if (denied) return denied;

  const adId = new URL(request.url).searchParams.get("ad") ?? "";
  if (!isSafeAdKey("x", adId)) return json({ error: "Invalid ad" }, 400);

  const [catalog, removed] = await Promise.all([readAdsCatalog(), readRemovedAds()]);
  const live = filterRemovedAds(catalog, removed).some((ad) => ad.ad_id === adId);
  const transcript = live ? transcriptFor(adId) : null;
  if (!transcript) return json({ error: "No transcript" }, 404);
  return json({ ad_id: adId, transcript });
}
