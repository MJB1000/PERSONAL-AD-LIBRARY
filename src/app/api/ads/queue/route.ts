import { NextResponse } from "next/server";
import {
  buildVoteQueue,
  MAX_VOTE_EXCLUDES,
  pageVoteQueue,
  parseVoteOrder,
} from "@/lib/catalogQuery";
import { RouteDeadlineError, withDeadline } from "@/lib/deadline";
import {
  adMatches,
  applyInsightFilters,
  hasNonBrandFilters,
  parseInsightFilters,
} from "@/lib/insightFilters";
import { insightLookup, publicInsight } from "@/lib/insights";
import { likedKeySet, loadViewerSnapshot } from "@/lib/viewerFeed";
import { isSafeAdKey, removedKey } from "@/lib/removals";
import { authorizeViewer } from "@/lib/viewerApiAuth";
import { coverKeys } from "@/lib/variantGroups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";
export const maxDuration = 10;

/** The handler itself must answer inside 2s. Cold start is outside this clock. */
const ROUTE_BUDGET_MS = 2000;

function limitOf(url: URL): number {
  const n = Number(url.searchParams.get("limit"));
  if (!Number.isFinite(n) || n < 1) return 4;
  return Math.min(8, Math.floor(n));
}

async function buildQueue(request: Request) {
  const url = new URL(request.url);
  const filters = parseInsightFilters(url.searchParams);
  const brandRaw = url.searchParams.get("brand") || url.searchParams.get("voteBrand");
  if (brandRaw && !isSafeAdKey(brandRaw, "x")) {
    return NextResponse.json({ error: "Invalid brand" }, { status: 400 });
  }
  const cursor = url.searchParams.get("cursor");
  const { feed, liked, variants } = await loadViewerSnapshot();
  const exclude = likedKeySet(liked.items);
  for (const like of liked.items) {
    for (const key of coverKeys(variants, like.brand_slug, like.ad_id)) exclude.add(key);
  }
  let extra = 0;
  for (const raw of url.searchParams.getAll("exclude")) {
    if (extra >= MAX_VOTE_EXCLUDES) break;
    const bar = raw.indexOf(":");
    if (bar <= 0) continue;
    const brand = raw.slice(0, bar);
    const adId = raw.slice(bar + 1);
    if (!isSafeAdKey(brand, adId)) continue;
    for (const key of coverKeys(variants, brand, adId)) exclude.add(key);
    extra += 1;
  }
  const order = parseVoteOrder(url.searchParams.get("order"));
  const lookup = insightLookup();
  const scoped = { ...filters, brand: brandRaw };
  const include = hasNonBrandFilters(filters)
    ? (ad: (typeof feed)[number]) => adMatches(ad, { ...filters, brand: null }, lookup)
    : undefined;
  const queue = buildVoteQueue(feed, brandRaw, exclude, order, include);
  const pool = feed.filter((ad) => !exclude.has(removedKey(ad.brand_slug, ad.ad_id)));
  const facets = applyInsightFilters(pool, scoped, lookup).facets;
  const paged = pageVoteQueue(queue, cursor, limitOf(url), order);
  return NextResponse.json(
    {
      ads: paged.page.map((item) => {
        const { brandRecency, ...ad } = item;
        void brandRecency;
        return { ...ad, ...publicInsight(ad.ad_id) };
      }),
      total: queue.length,
      nextCursor: paged.nextCursor,
      facets,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(request: Request) {
  const denied = await authorizeViewer();
  if (denied) return denied;
  try {
    return await withDeadline(ROUTE_BUDGET_MS, buildQueue(request));
  } catch (err) {
    if (err instanceof RouteDeadlineError) {
      console.error("ads queue deadline");
      return NextResponse.json(
        { error: "Timed out" },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }
}
