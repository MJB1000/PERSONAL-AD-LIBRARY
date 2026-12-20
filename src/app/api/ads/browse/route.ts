import { NextResponse } from "next/server";
import { isAdSort, isAdTimeWindow } from "@/lib/adFilters";
import { browseAds, pageSorted, toCard } from "@/lib/catalogQuery";
import { publicInsight } from "@/lib/insights";
import { loadViewerSnapshot } from "@/lib/viewerFeed";
import { isSafeAdKey } from "@/lib/removals";
import { authorizeViewer } from "@/lib/viewerApiAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

function limitOf(url: URL): number {
  const n = Number(url.searchParams.get("limit"));
  if (!Number.isFinite(n) || n < 1) return 24;
  return Math.min(48, Math.floor(n));
}

export async function GET(request: Request) {
  const denied = await authorizeViewer();
  if (denied) return denied;

  const url = new URL(request.url);
  const brand = url.searchParams.get("brand") ?? "";
  if (!isSafeAdKey(brand, "x")) {
    return NextResponse.json({ error: "Invalid brand" }, { status: 400 });
  }
  const sortRaw = url.searchParams.get("sort");
  const windowRaw = url.searchParams.get("window");
  const sort = isAdSort(sortRaw) ? sortRaw : "recent";
  const timeWindow = isAdTimeWindow(windowRaw) ? windowRaw : "all";
  const { feed, brands } = await loadViewerSnapshot();
  const known = brands.some((item) => item.slug === brand) || feed.some((ad) => ad.brand_slug === brand);
  if (!known) {
    return NextResponse.json({ error: "Brand not found" }, { status: 404 });
  }
  const sorted = browseAds(feed, brand, sort, timeWindow);
  const paged = pageSorted(sorted, url.searchParams.get("cursor"), limitOf(url), "exact");
  return NextResponse.json(
    {
      ads: paged.page.map((ad) => toCard(ad, publicInsight(ad.ad_id))),
      total: sorted.length,
      nextCursor: paged.nextCursor,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
