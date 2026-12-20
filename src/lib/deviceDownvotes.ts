import type { DownvoteSource } from "./downvotes";
import { isSafeAdKey, removedKey } from "./removals";

/** Last known downvote list on this device. Rebuilds the server file if it is missing or corrupt. */
export const DEVICE_DOWNVOTES_KEY = "ad-archive-device-downvotes";
export const DEVICE_DOWNVOTES_EVENT = "ad-archive-device-downvotes";

export type DeviceDownvote = {
  brandSlug: string;
  adId: string;
  downvotedAt: string;
};

function dispatch() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(DEVICE_DOWNVOTES_EVENT));
}

export function readDeviceDownvotes(): DeviceDownvote[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(DEVICE_DOWNVOTES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: DeviceDownvote[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const brandSlug = (item as { brandSlug?: unknown }).brandSlug;
      const adId = (item as { adId?: unknown }).adId;
      const downvotedAt = (item as { downvotedAt?: unknown }).downvotedAt;
      if (typeof brandSlug !== "string" || typeof adId !== "string") continue;
      if (!isSafeAdKey(brandSlug, adId)) continue;
      if (typeof downvotedAt !== "string" || !Number.isFinite(Date.parse(downvotedAt))) {
        continue;
      }
      out.push({ brandSlug, adId, downvotedAt });
    }
    return out;
  } catch {
    return [];
  }
}

export function writeDeviceDownvotes(items: DeviceDownvote[]): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(DEVICE_DOWNVOTES_KEY, JSON.stringify(items));
  } catch {
    /* private mode / quota */
  }
  dispatch();
}

export function rememberDeviceDownvote(item: DeviceDownvote): void {
  const key = removedKey(item.brandSlug, item.adId);
  const next = readDeviceDownvotes().filter(
    (entry) => removedKey(entry.brandSlug, entry.adId) !== key
  );
  next.push(item);
  writeDeviceDownvotes(next);
}

export function forgetDeviceDownvote(brandSlug: string, adId: string): void {
  const key = removedKey(brandSlug, adId);
  const next = readDeviceDownvotes().filter(
    (entry) => removedKey(entry.brandSlug, entry.adId) !== key
  );
  writeDeviceDownvotes(next);
}

/**
 * A healthy server list replaces this phone's copy.
 * A missing or corrupt server file is rebuilt from whatever this phone still has.
 */
export function replayPlan(
  source: DownvoteSource,
  local: DeviceDownvote[]
): DeviceDownvote[] {
  if (source === "missing" || source === "corrupt") return local;
  return [];
}
