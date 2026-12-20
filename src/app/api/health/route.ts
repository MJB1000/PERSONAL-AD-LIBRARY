import { NextResponse } from "next/server";
import { RouteDeadlineError, withDeadline } from "@/lib/deadline";
import { probeLikedList } from "@/lib/likedAdsStore";
import { countLiveVoteQueue } from "@/lib/viewerFeed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";
export const maxDuration = 10;

const HEALTH_BUDGET_MS = 2000;

/**
 * Auth-free liveness. Without `Authorization: Bearer $CRON_SECRET` the body
 * is only booleans. Timings stay behind the secret so a probe cannot leak
 * how full the bucket read was.
 */
function detailed(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  const value = await work();
  return { value, ms: performance.now() - start };
}

export async function GET(request: Request) {
  const started = performance.now();
  let r2 = false;
  let queue = false;
  let r2Ms = 0;
  let queueMs = 0;
  try {
    const checks = await withDeadline(
      HEALTH_BUDGET_MS,
      Promise.all([timed(probeLikedList), timed(countLiveVoteQueue)])
    );
    r2 = checks[0].value;
    r2Ms = checks[0].ms;
    queue = checks[1].value >= 1;
    queueMs = checks[1].ms;
  } catch (err) {
    if (!(err instanceof RouteDeadlineError)) {
      console.error("health check failed", err instanceof Error ? err.message : err);
    } else {
      console.error("health check deadline");
    }
  }
  const ok = r2 && queue;
  const body = detailed(request)
    ? {
        ok,
        r2,
        queue,
        timings: {
          r2Ms: Math.round(r2Ms),
          queueMs: Math.round(queueMs),
          totalMs: Math.round(performance.now() - started),
        },
      }
    : { ok, r2, queue };
  return NextResponse.json(body, {
    status: ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
