import { canonicalLikedAt } from "./likes";
import { isSafeAdKey } from "./removals";

/**
 * Ads queued for the AD DROP bot.
 * An external handoff script reads this file and later marks items `sent`.
 * Keep the field names exact.
 */
export const ADROP_QUEUE_PATH = "_viewer/adrop-queue.json";

export const ADROP_NOTE_MAX = 500;

export const ADROP_QUEUE_NOTE =
  "Ads queued for the AD DROP bot. Read by an external handoff script, which marks items sent.";

export type AdropStatus = "queued" | "sent";

export type AdropItem = {
  ad_id: string;
  brand: string;
  brand_name: string;
  note: string;
  queued_at: string;
  status: AdropStatus;
  sent_at?: string;
};

export type AdropFile = {
  version: 1;
  note: string;
  items: AdropItem[];
};

export type AdropOp =
  | { action: "queue"; ad_id: string; brand: string; brand_name: string; note?: string }
  | { action: "unqueue"; ad_id: string };

export type AdropReport = {
  ad_id: string;
  reason: "invalid" | "sent" | "missing";
};

function cleanNote(note: unknown): string | null {
  if (note == null) return "";
  if (typeof note !== "string") return null;
  const trimmed = note.trim();
  if (trimmed.length > ADROP_NOTE_MAX) return null;
  return trimmed;
}

function cleanName(name: unknown, fallback: string): string {
  if (typeof name !== "string") return fallback;
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 300) : fallback;
}

export function parseAdropQueue(raw: string): AdropItem[] | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const rows = Array.isArray(data)
    ? data
    : data && typeof data === "object"
      ? (data as { items?: unknown }).items
      : null;
  if (!Array.isArray(rows)) return null;

  const byId = new Map<string, AdropItem>();
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const adId = row.ad_id;
    const brand = row.brand;
    if (typeof adId !== "string" || typeof brand !== "string") continue;
    if (!isSafeAdKey(brand, adId)) continue;
    const status = row.status == null ? "queued" : row.status;
    if (status !== "queued" && status !== "sent") continue;
    const at = row.queued_at;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    const note = cleanNote(row.note == null ? "" : row.note);
    if (note == null) continue;
    const next: AdropItem = {
      ad_id: adId,
      brand,
      brand_name: cleanName(row.brand_name, brand),
      note,
      queued_at: new Date(at).toISOString(),
      status,
    };
    if (status === "sent" && typeof row.sent_at === "string" && Number.isFinite(Date.parse(row.sent_at))) {
      next.sent_at = new Date(row.sent_at).toISOString();
    }
    byId.set(adId, next);
  }
  return sortItems([...byId.values()]);
}

export function serializeAdropQueue(items: AdropItem[]): string {
  const file: AdropFile = {
    version: 1,
    note: ADROP_QUEUE_NOTE,
    items: sortItems(items),
  };
  return JSON.stringify(file, null, 2);
}

function sortItems(items: AdropItem[]): AdropItem[] {
  return items.slice().sort((a, b) => {
    const byTime = b.queued_at.localeCompare(a.queued_at);
    if (byTime !== 0) return byTime;
    return a.ad_id.localeCompare(b.ad_id);
  });
}

/**
 * Queue adds or refreshes an item. A queued row keeps its original time and
 * takes the new note. A sent row is re-queued. Unqueue removes a queued row
 * and leaves a sent row in place.
 */
export function applyAdropOps(
  existing: AdropItem[],
  ops: AdropOp[],
  nowMs: number = Date.now()
): { items: AdropItem[]; changed: boolean; reported: AdropReport[] } {
  const map = new Map(existing.map((item) => [item.ad_id, item]));
  const reported: AdropReport[] = [];
  let changed = false;

  for (const op of ops) {
    if (op.action === "unqueue") {
      if (typeof op.ad_id !== "string" || !isSafeAdKey("x", op.ad_id)) {
        reported.push({ ad_id: typeof op.ad_id === "string" ? op.ad_id : "", reason: "invalid" });
        continue;
      }
      const current = map.get(op.ad_id);
      if (!current) {
        reported.push({ ad_id: op.ad_id, reason: "missing" });
        continue;
      }
      if (current.status === "sent") {
        reported.push({ ad_id: op.ad_id, reason: "sent" });
        continue;
      }
      map.delete(op.ad_id);
      changed = true;
      continue;
    }

    const note = cleanNote(op.note);
    if (
      !isSafeAdKey(op.brand, op.ad_id) ||
      note == null ||
      typeof op.brand_name !== "string"
    ) {
      reported.push({ ad_id: op.ad_id, reason: "invalid" });
      continue;
    }
    const current = map.get(op.ad_id);
    if (!current) {
      map.set(op.ad_id, {
        ad_id: op.ad_id,
        brand: op.brand,
        brand_name: cleanName(op.brand_name, op.brand),
        note,
        queued_at: canonicalLikedAt(undefined, nowMs),
        status: "queued",
      });
      changed = true;
      continue;
    }
    if (current.status === "sent") {
      map.set(op.ad_id, {
        ad_id: op.ad_id,
        brand: op.brand,
        brand_name: cleanName(op.brand_name, op.brand),
        note,
        queued_at: canonicalLikedAt(undefined, nowMs),
        status: "queued",
      });
      changed = true;
      continue;
    }
    const nextName = cleanName(op.brand_name, op.brand);
    if (current.note === note && current.brand === op.brand && current.brand_name === nextName) {
      continue;
    }
    map.set(op.ad_id, {
      ...current,
      brand: op.brand,
      brand_name: nextName,
      note,
      status: "queued",
    });
    changed = true;
  }

  return { items: sortItems([...map.values()]), changed, reported };
}
