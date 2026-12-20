import { NextResponse } from "next/server";
import { compareNewest } from "@/lib/catalogQuery";
import { loadViewerSnapshot } from "@/lib/viewerFeed";
import { authorizeViewer } from "@/lib/viewerApiAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

export async function GET() {
  const denied = await authorizeViewer();
  if (denied) return denied;

  const { feed, brands } = await loadViewerSnapshot();
  const counts = new Map<string, number>();
  const thumbs = new Map<string, { start_date: string | null; ad_id: string; poster: string | null }>();

  for (const ad of feed) {
    counts.set(ad.brand_slug, (counts.get(ad.brand_slug) ?? 0) + 1);
    const poster = ad.posters?.[0] ?? null;
    const prev = thumbs.get(ad.brand_slug);
    const next = { start_date: ad.start_date, ad_id: ad.ad_id, poster };
    if (!prev || compareNewest(next, prev) < 0) thumbs.set(ad.brand_slug, next);
  }

  const rows = brands
    .map((brand) => ({
      slug: brand.slug,
      name: brand.name,
      count: counts.get(brand.slug) ?? 0,
      poster: thumbs.get(brand.slug)?.poster ?? null,
      ads_library_url: brand.ads_library_url ?? null,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return NextResponse.json(
    { brands: rows },
    { headers: { "Cache-Control": "no-store" } }
  );
}
