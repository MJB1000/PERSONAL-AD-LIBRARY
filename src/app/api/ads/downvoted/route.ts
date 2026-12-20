import { NextResponse } from "next/server";
import { toCard } from "@/lib/catalogQuery";
import { RouteDeadlineError, withDeadline } from "@/lib/deadline";
import { applyInsightFilters, parseInsightFilters } from "@/lib/insightFilters";
import { insightLookup, publicInsight } from "@/lib/insights";
import { loadViewerSnapshot } from "@/lib/viewerFeed";
import { removedKey } from "@/lib/removals";
import { authorizeViewer } from "@/lib/viewerApiAuth";
import { adKey, collapseRefs } from "@/lib/variantGroups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";
export const maxDuration = 10;

const ROUTE_BUDGET_MS = 2000;

async function buildDownvoted(request: Request) {
  const url = new URL(request.url);
  const keysOnly = url.searchParams.get("keys") === "1";
  const { visible, downvoted, variants } = await loadViewerSnapshot();
  const living = new Set(visible.map((ad) => adKey(ad.brand_slug, ad.ad_id)));
  const items = collapseRefs(
    downvoted.items,
    variants,
    (item) => item.downvoted_at,
    living
  );
  if (keysOnly) {
    return NextResponse.json(
      { source: downvoted.source, items },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const byKey = new Map(
    visible.map((ad) => [removedKey(ad.brand_slug, ad.ad_id), ad])
  );
  const rows = items.flatMap((item) => {
    const ad = byKey.get(removedKey(item.brand_slug, item.ad_id));
    if (!ad) return [];
    return [{ ad, downvoted_at: item.downvoted_at }];
  });
  const filters = parseInsightFilters(url.searchParams);
  const allowed = new Set(
    applyInsightFilters(
      rows.map((row) => row.ad),
      filters,
      insightLookup()
    ).ads.map((ad) => removedKey(ad.brand_slug, ad.ad_id))
  );
  const ads = rows
    .filter((row) => allowed.has(removedKey(row.ad.brand_slug, row.ad.ad_id)))
    .map((row) => ({ ...toCard(row.ad, publicInsight(row.ad.ad_id)), downvoted_at: row.downvoted_at }));

  return NextResponse.json(
    { source: downvoted.source, items, ads, total: ads.length },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(request: Request) {
  const denied = await authorizeViewer();
  if (denied) return denied;
  try {
    return await withDeadline(ROUTE_BUDGET_MS, buildDownvoted(request));
  } catch (err) {
    if (err instanceof RouteDeadlineError) {
      console.error("ads downvoted deadline");
      return NextResponse.json(
        { error: "Timed out" },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }
}
