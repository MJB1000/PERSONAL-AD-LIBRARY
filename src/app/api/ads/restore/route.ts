import { NextResponse } from "next/server";
import { restoreDownvotes } from "@/lib/downvotedAdsStore";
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

/** Put a downvoted creative back on the feed. Idempotent. */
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

  if (
    typeof brandSlug !== "string" ||
    typeof adId !== "string" ||
    !isSafeAdKey(brandSlug, adId)
  ) {
    return NextResponse.json({ error: "Invalid ad" }, { status: 400 });
  }

  if (!isR2Configured()) {
    logR2NotConfigured();
    return NextResponse.json(
      { error: "Media store is not configured." },
      { status: 503 }
    );
  }

  try {
    const ids = siblingIds(readVariantIndex(), brandSlug, adId);
    const { restored } = await restoreDownvotes(brandSlug, ids);
    return NextResponse.json({
      ok: true,
      brand_slug: brandSlug,
      ad_id: adId,
      restored,
    });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    console.error(
      "ad restore failed",
      brandSlug,
      adId,
      err instanceof Error ? err.message : err
    );
    return NextResponse.json(
      { error: "Could not restore this creative." },
      { status: 502 }
    );
  }
}
