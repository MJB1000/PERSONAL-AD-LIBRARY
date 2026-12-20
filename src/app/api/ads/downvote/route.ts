import { NextResponse } from "next/server";
import { readAdsCatalog } from "@/lib/data";
import { recordDownvotes } from "@/lib/downvotedAdsStore";
import { isSafeAdKey } from "@/lib/removals";
import { readVariantIndex, siblingIds } from "@/lib/variantGroups";
import {
  isR2Configured,
  logR2NotConfigured,
  StorageNotConfiguredError,
} from "@/lib/r2";
import { authorizeViewer } from "@/lib/viewerApiAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

/**
 * Soft downvote. Idempotent: a repeat call keeps the original downvoted_at.
 * The creative leaves the feed and is permanently removed after 24 hours.
 */
export async function POST(request: Request) {
  const denied = await authorizeViewer();
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const brandSlug =
    body && typeof body === "object"
      ? (body as { brand_slug?: unknown }).brand_slug
      : undefined;
  const adId =
    body && typeof body === "object"
      ? (body as { ad_id?: unknown }).ad_id
      : undefined;
  const downvotedAt =
    body && typeof body === "object"
      ? (body as { downvoted_at?: unknown }).downvoted_at
      : undefined;

  if (
    typeof brandSlug !== "string" ||
    typeof adId !== "string" ||
    !isSafeAdKey(brandSlug, adId)
  ) {
    return NextResponse.json({ error: "Invalid ad" }, { status: 400 });
  }

  const catalog = await readAdsCatalog();
  const ad = catalog.find(
    (entry) => entry.brand_slug === brandSlug && entry.ad_id === adId
  );
  if (!ad) {
    return NextResponse.json({ error: "Ad not found" }, { status: 404 });
  }

  if (!isR2Configured()) {
    logR2NotConfigured();
    return NextResponse.json(
      { error: "Media store is not configured." },
      { status: 503 }
    );
  }

  try {
    const siblings = siblingIds(readVariantIndex(), brandSlug, adId).filter((id) =>
      catalog.some((entry) => entry.brand_slug === brandSlug && entry.ad_id === id)
    );
    const ids = [adId, ...siblings.filter((id) => id !== adId)];
    const recorded = await recordDownvotes(brandSlug, ids, downvotedAt);
    return NextResponse.json({
      ok: true,
      brand_slug: brandSlug,
      ad_id: adId,
      already: recorded.already,
      downvoted_at: recorded.downvoted_at,
    });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    console.error(
      "ad downvote failed",
      brandSlug,
      adId,
      err instanceof Error ? err.message : err
    );
    return NextResponse.json(
      { error: "Could not downvote this creative." },
      { status: 502 }
    );
  }
}
