import { NextResponse } from "next/server";
import { readAdsCatalog } from "@/lib/data";
import { restoreDownvotes } from "@/lib/downvotedAdsStore";
import { isSafeAdKey } from "@/lib/removals";
import {
  isR2Configured,
  logR2NotConfigured,
  StorageNotConfiguredError,
  s3ErrorMessage,
} from "@/lib/r2";
import { deleteAdMedia, recordRemoval } from "@/lib/removedAdsStore";
import { authorizeViewer } from "@/lib/viewerApiAuth";
import { readVariantIndex, siblingIds } from "@/lib/variantGroups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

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
    const ids = siblingIds(readVariantIndex(), brandSlug, adId);
    const targets = ids
      .map((id) =>
        catalog.find((entry) => entry.brand_slug === brandSlug && entry.ad_id === id)
      )
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    let recorded = { already: true };
    let mediaDeleted = 0;
    let mediaError: string | null = null;
    for (const target of targets) {
      const saved = await recordRemoval(target.brand_slug, target.ad_id);
      if (target.ad_id === adId) recorded = saved;
      const media = await deleteAdMedia(target);
      mediaDeleted += media.deleted;
      if (media.error) mediaError = media.error;
    }
    try {
      await restoreDownvotes(
        brandSlug,
        targets.map((target) => target.ad_id)
      );
    } catch (err) {
      console.error(
        "downvoted list was not cleared after a permanent remove",
        brandSlug,
        adId,
        s3ErrorMessage(err)
      );
    }
    const media = { deleted: mediaDeleted, error: mediaError };
    if (media.error) {
      console.error(
        "ad media delete incomplete",
        brandSlug,
        adId,
        media.error
      );
    }
    return NextResponse.json({
      ok: true,
      brand_slug: brandSlug,
      ad_id: adId,
      already: recorded.already,
      media_deleted: media.deleted,
      media_error: media.error,
    });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    console.error(
      "ad remove failed",
      brandSlug,
      adId,
      err instanceof Error ? err.message : err
    );
    return NextResponse.json(
      { error: "Could not remove this creative." },
      { status: 502 }
    );
  }
}
