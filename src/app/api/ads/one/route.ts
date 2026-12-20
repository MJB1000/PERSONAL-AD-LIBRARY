import { NextResponse } from "next/server";
import { publicInsight } from "@/lib/insights";
import { loadViewerSnapshot } from "@/lib/viewerFeed";
import { isSafeAdKey } from "@/lib/removals";
import { authorizeViewer } from "@/lib/viewerApiAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

export async function GET(request: Request) {
  const denied = await authorizeViewer();
  if (denied) return denied;

  const url = new URL(request.url);
  const brand = url.searchParams.get("brand") ?? "";
  const adId = url.searchParams.get("id") ?? "";
  if (!isSafeAdKey(brand, adId)) {
    return NextResponse.json({ error: "Invalid ad" }, { status: 400 });
  }
  const { visible } = await loadViewerSnapshot();
  const ad = visible.find(
    (item) => item.brand_slug === brand && item.ad_id === adId
  );
  if (!ad) return NextResponse.json({ error: "Ad not found" }, { status: 404 });
  return NextResponse.json(
    { ad: { ...ad, ...publicInsight(ad.ad_id) } },
    { headers: { "Cache-Control": "no-store" } }
  );
}
