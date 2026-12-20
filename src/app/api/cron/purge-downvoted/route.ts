import { NextResponse } from "next/server";
import { isCronAuthorized } from "@/lib/cronAuth";
import { purgeExpiredDownvotes } from "@/lib/downvotedAdsStore";
import { isR2Configured, logR2NotConfigured } from "@/lib/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";
export const maxDuration = 60;

/** Leave room to write the JSON response before the platform kills the function. */
const CRON_PURGE_BUDGET_MS = 45_000;

/**
 * Daily Vercel Cron. Also runs opportunistically when a viewer page loads.
 * Deletes only downvotes that are at least 24 hours old.
 *
 * Set CRON_SECRET on the Vercel project. Cron invocations then send
 * `Authorization: Bearer <CRON_SECRET>`. If the variable is unset, this
 * route accepts the Vercel cron user-agent or `x-vercel-cron: 1`.
 */
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isR2Configured()) {
    logR2NotConfigured();
    return NextResponse.json(
      { error: "Media store is not configured." },
      { status: 503 }
    );
  }
  try {
    const result = await purgeExpiredDownvotes(Date.now(), {
      budgetMs: CRON_PURGE_BUDGET_MS,
    });
    return NextResponse.json({
      ok: true,
      deleted: result.deleted.length,
      deferred: result.deferred,
      items: result.deleted,
    });
  } catch (err) {
    console.error(
      "cron purge failed",
      err instanceof Error ? err.message : err
    );
    return NextResponse.json({ error: "Purge failed" }, { status: 502 });
  }
}
