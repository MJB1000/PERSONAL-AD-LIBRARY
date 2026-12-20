import { NextResponse } from "next/server";
import { toCard } from "@/lib/catalogQuery";
import { applyInsightFilters, parseInsightFilters } from "@/lib/insightFilters";
import { insightLookup, publicInsight } from "@/lib/insights";
import { loadViewerSnapshot } from "@/lib/viewerFeed";
import { isSafeAdKey, removedKey } from "@/lib/removals";
import { authorizeViewer } from "@/lib/viewerApiAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

const MAX_KEYS = 80;

export async function POST(request: Request) {
  const denied = await authorizeViewer();
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const raw =
    body && typeof body === "object"
      ? (body as { keys?: unknown; view?: unknown }).keys
      : undefined;
  const view =
    body && typeof body === "object"
      ? (body as { view?: unknown }).view
      : undefined;
  if (!Array.isArray(raw) || raw.length > MAX_KEYS) {
    return NextResponse.json({ error: "Invalid keys" }, { status: 400 });
  }
  if (view != null && view !== "card" && view !== "full") {
    return NextResponse.json({ error: "Invalid view" }, { status: 400 });
  }

  const wanted: string[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      return NextResponse.json({ error: "Invalid key" }, { status: 400 });
    }
    const brand = (item as { brand_slug?: unknown }).brand_slug;
    const adId = (item as { ad_id?: unknown }).ad_id;
    if (
      typeof brand !== "string" ||
      typeof adId !== "string" ||
      !isSafeAdKey(brand, adId)
    ) {
      return NextResponse.json({ error: "Invalid ad" }, { status: 400 });
    }
    wanted.push(removedKey(brand, adId));
  }

  const full = view === "full";
  if (full && wanted.length > 40) {
    return NextResponse.json({ error: "Too many ads" }, { status: 400 });
  }

  const { visible } = await loadViewerSnapshot();
  const byKey = new Map(
    visible.map((ad) => [removedKey(ad.brand_slug, ad.ad_id), ad])
  );
  const found = wanted
    .map((key) => byKey.get(key))
    .filter((ad): ad is NonNullable<typeof ad> => Boolean(ad));
  const filters = parseInsightFilters(new URL(request.url).searchParams);
  const applied = applyInsightFilters(found, filters, insightLookup());

  return NextResponse.json(
    {
      ads: full
        ? applied.ads.map((ad) => ({ ...ad, ...publicInsight(ad.ad_id) }))
        : applied.ads.map((ad) => toCard(ad, publicInsight(ad.ad_id))),
      total: applied.ads.length,
      facets: applied.facets,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
