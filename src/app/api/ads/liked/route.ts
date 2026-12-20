import { NextResponse } from "next/server";
import { readAdsCatalog } from "@/lib/data";
import { applyLikedBatch, LikedListCorruptError, readLikedSnapshot } from "@/lib/likedAdsStore";
import type { LikeOp } from "@/lib/likes";
import { filterRemovedAds, isSafeAdKey, removedKey } from "@/lib/removals";
import { readRemovedAds } from "@/lib/removedAdsStore";
import {
  adKey,
  collapseRefs,
  expandLikeOps,
  readVariantIndex,
} from "@/lib/variantGroups";
import {
  isR2Configured,
  logR2NotConfigured,
  StorageNotConfiguredError,
} from "@/lib/r2";
import { authorizeViewer } from "@/lib/viewerApiAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

const MAX_OPS = 1000;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET() {
  const denied = await authorizeViewer();
  if (denied) return denied;
  const [liked, catalog, removed] = await Promise.all([
    readLikedSnapshot(),
    readAdsCatalog(),
    readRemovedAds(),
  ]);
  const living = new Set(
    filterRemovedAds(catalog, removed).map((ad) => adKey(ad.brand_slug, ad.ad_id))
  );
  return json({
    liked: collapseRefs(liked.items, readVariantIndex(), (item) => item.liked_at, living),
    source: liked.source,
  });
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

  const raw =
    body && typeof body === "object"
      ? (body as { ops?: unknown }).ops
      : undefined;
  if (!Array.isArray(raw) || raw.length > MAX_OPS) {
    return json({ error: "Invalid ops" }, 400);
  }

  const ops: LikeOp[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      return json({ error: "Invalid op" }, 400);
    }
    const action = (item as { action?: unknown }).action;
    const brand = (item as { brand_slug?: unknown }).brand_slug;
    const adId = (item as { ad_id?: unknown }).ad_id;
    const likedAt = (item as { liked_at?: unknown }).liked_at;
    if (action !== "like" && action !== "unlike") {
      return json({ error: "Invalid op" }, 400);
    }
    if (
      typeof brand !== "string" ||
      typeof adId !== "string" ||
      !isSafeAdKey(brand, adId)
    ) {
      return json({ error: "Invalid ad" }, 400);
    }
    if (likedAt != null && typeof likedAt !== "string") {
      return json({ error: "Invalid op" }, 400);
    }
    ops.push({
      action,
      brand_slug: brand,
      ad_id: adId,
      liked_at: typeof likedAt === "string" ? likedAt : undefined,
    });
  }

  if (!isR2Configured()) {
    logR2NotConfigured();
    return json({ error: "Media store is not configured." }, 503);
  }

  try {
    const [catalog, removed] = await Promise.all([
      readAdsCatalog(),
      readRemovedAds(),
    ]);
    const allowed = new Set(
      filterRemovedAds(catalog, removed).map((ad) =>
        removedKey(ad.brand_slug, ad.ad_id)
      )
    );
    const filtered = expandLikeOps(ops, readVariantIndex()).filter(
      (op) =>
        op.action === "unlike" ||
        allowed.has(removedKey(op.brand_slug, op.ad_id))
    );
    const liked = await applyLikedBatch(filtered);
    const living = new Set(allowed);
    return json({
      ok: true,
      liked: collapseRefs(liked, readVariantIndex(), (item) => item.liked_at, living),
    });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) {
      return json({ error: err.message }, 503);
    }
    if (err instanceof LikedListCorruptError) {
      return json({ error: err.message }, 409);
    }
    console.error(
      "liked batch failed",
      err instanceof Error ? err.message : err
    );
    return json({ error: "Could not save likes." }, 502);
  }
}
