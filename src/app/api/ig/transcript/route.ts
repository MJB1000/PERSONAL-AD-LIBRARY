import { NextResponse } from "next/server";
import { IG_ID } from "@/lib/igQueue";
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

  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!IG_ID.test(id)) return json({ error: "Invalid id" }, 400);

  const queue = await readIgQueueSnapshot();
  if (queue.source === "corrupt") {
    return json({ error: "Instagram queue is unreadable. It was not overwritten.", source: "corrupt" }, 409);
  }
  if (queue.hidden.includes(id)) return json({ error: "No transcript" }, 404);

  const saves = await readIgSaves();
  const save = saves.items[id];
  if (!save) return json({ error: "No transcript" }, 404);
  return json({ id, transcript: save.transcript });
}
