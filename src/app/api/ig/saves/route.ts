import { NextResponse } from "next/server";
import { mergeIg, parseIgFilters } from "@/lib/igFeed";
import { readIgQueueSnapshot } from "@/lib/igQueueStore";
import { readIgSaves } from "@/lib/igSaves";
import { isR2Configured, logR2NotConfigured } from "@/lib/r2";
import { authorizeViewer } from "@/lib/viewerApiAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "syd1";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  const denied = await authorizeViewer();
  if (denied) return denied;
  if (!isR2Configured()) {
    logR2NotConfigured();
    return json({ error: "Media store is not configured." }, 503);
  }

  const queue = await readIgQueueSnapshot();
  if (queue.source === "corrupt") {
    return json({ error: "Instagram queue is unreadable. It was not overwritten.", source: "corrupt" }, 409);
  }
  const saves = await readIgSaves();
  const filters = parseIgFilters(new URL(request.url).searchParams);
  return json(mergeIg(queue, saves, filters));
}
