import { canonicalLikedAt } from "./likes";
import { parseIgUrl, type IgKind } from "./igUrl";

/**
 * Instagram posts shared into the viewer.
 * Written only by /api/ig-share and /api/ig/queue.
 * An external processor reads this file. Keep the field names exact.
 */
export const IG_QUEUE_PATH = "_viewer/ig-queue.json";

export const IG_NOTE_MAX = 500;
export const IG_MAX_ITEMS = 5000;
export const IG_MAX_HIDDEN = 10000;

export const IG_QUEUE_NOTE =
  "Instagram posts shared to the viewer. Written only by the viewer (/api/ig-share, /api/ig/queue). Read by an external processor that fills _viewer/ig-saves.json.";

export const IG_ID = /^(share-)?[A-Za-z0-9_-]{5,64}$/;

export type IgQueueSource = "shortcut" | "paste" | "android" | "import";

export type IgQueueItem = {
  id: string;
  url: string;
  kind: IgKind;
  note: string;
  shared_at: string;
  source: IgQueueSource;
};

export type IgQueueFile = {
  version: 1;
  note: string;
  items: IgQueueItem[];
  hidden: string[];
};

export type IgQueueState = {
  items: IgQueueItem[];
  hidden: string[];
};

export type IgQueueOp =
  | {
      action: "add";
      url?: string;
      text?: string;
      note?: string;
      source: IgQueueSource;
    }
  | { action: "remove"; id: string }
  | { action: "note"; id: string; note?: string; url?: string };

export type IgQueueStatus = "queued" | "updated" | "removed";

export type IgQueueApply =
  | {
      ok: true;
      items: IgQueueItem[];
      hidden: string[];
      changed: boolean;
      status: IgQueueStatus;
      item: IgQueueItem | null;
    }
  | { ok: false; error: string };

const SOURCES = new Set<IgQueueSource>(["shortcut", "paste", "android", "import"]);
const KINDS = new Set<IgKind>(["p", "reel", "tv", "share"]);

function takeNote(note: unknown): { ok: true; note: string } | { ok: false; error: string } {
  if (note == null) return { ok: true, note: "" };
  if (typeof note !== "string") return { ok: false, error: "Invalid note" };
  const trimmed = note.trim();
  if (trimmed.length > IG_NOTE_MAX) return { ok: false, error: "Note is too long" };
  return { ok: true, note: trimmed };
}

function isSource(value: unknown): value is IgQueueSource {
  return typeof value === "string" && SOURCES.has(value as IgQueueSource);
}

function isKind(value: unknown): value is IgKind {
  return typeof value === "string" && KINDS.has(value as IgKind);
}

function normalizeItem(item: unknown): IgQueueItem | null {
  if (!item || typeof item !== "object") return null;
  const row = item as Record<string, unknown>;
  if (typeof row.id !== "string" || !IG_ID.test(row.id)) return null;
  if (typeof row.url !== "string" || !row.url.trim()) return null;
  if (!isKind(row.kind) || !isSource(row.source)) return null;
  if (typeof row.shared_at !== "string" || !Number.isFinite(Date.parse(row.shared_at))) return null;
  const note = takeNote(row.note == null ? "" : row.note);
  if (!note.ok) return null;
  return {
    id: row.id,
    url: row.url,
    kind: row.kind,
    note: note.note,
    shared_at: new Date(row.shared_at).toISOString(),
    source: row.source,
  };
}

/** Tolerant read. A bare array is the item list. Malformed entries are dropped. */
export function parseIgQueue(raw: string): IgQueueState | null {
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
  if (rows == null) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  } else if (!Array.isArray(rows)) {
    return null;
  }

  const items: IgQueueItem[] = [];
  const seen = new Set<string>();
  for (const row of rows ?? []) {
    const item = normalizeItem(row);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }

  const hiddenRaw =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as { hidden?: unknown }).hidden
      : undefined;
  const hidden: string[] = [];
  if (hiddenRaw == null) {
    /* missing hidden list */
  } else if (!Array.isArray(hiddenRaw)) {
    return null;
  } else {
    const hiddenSeen = new Set<string>();
    for (const id of hiddenRaw) {
      if (typeof id !== "string" || !IG_ID.test(id) || hiddenSeen.has(id)) continue;
      hiddenSeen.add(id);
      hidden.push(id);
    }
  }

  return { items, hidden };
}

export function serializeIgQueue(state: IgQueueState): string {
  const file: IgQueueFile = {
    version: 1,
    note: IG_QUEUE_NOTE,
    items: state.items,
    hidden: state.hidden,
  };
  return JSON.stringify(file, null, 2);
}

function without(hidden: string[], id: string): { hidden: string[]; changed: boolean } {
  if (!hidden.includes(id)) return { hidden, changed: false };
  return { hidden: hidden.filter((item) => item !== id), changed: true };
}

function applyOne(
  items: IgQueueItem[],
  hidden: string[],
  op: IgQueueOp,
  nowMs: number
): IgQueueApply {
  if (!op || typeof op !== "object") return { ok: false, error: "Invalid action" };

  if (op.action === "remove") {
    if (typeof op.id !== "string" || !IG_ID.test(op.id)) return { ok: false, error: "Invalid id" };
    const nextItems = items.filter((item) => item.id !== op.id);
    const already = hidden.includes(op.id);
    if (!already && hidden.length >= IG_MAX_HIDDEN) {
      return { ok: false, error: "The hidden list is full" };
    }
    return {
      ok: true,
      items: nextItems,
      hidden: already ? hidden : [...hidden, op.id],
      changed: nextItems.length !== items.length || !already,
      status: "removed",
      item: null,
    };
  }

  if (op.action === "note") {
    if (typeof op.id !== "string" || !IG_ID.test(op.id)) return { ok: false, error: "Invalid id" };
    const note = takeNote(op.note);
    if (!note.ok) return note;
    const index = items.findIndex((item) => item.id === op.id);
    if (index >= 0) {
      const current = items[index];
      if (current.note === note.note) {
        return { ok: true, items, hidden, changed: false, status: "updated", item: current };
      }
      const next = items.slice();
      const updated: IgQueueItem = { ...current, note: note.note };
      next[index] = updated;
      return { ok: true, items: next, hidden, changed: true, status: "updated", item: updated };
    }
    const parsed = typeof op.url === "string" ? parseIgUrl(op.url) : null;
    if (!parsed || parsed.id !== op.id) {
      return { ok: false, error: "URL does not match id" };
    }
    if (items.length >= IG_MAX_ITEMS) return { ok: false, error: "The Instagram queue is full" };
    const created: IgQueueItem = {
      id: parsed.id,
      url: parsed.url,
      kind: parsed.kind,
      note: note.note,
      shared_at: canonicalLikedAt(undefined, nowMs),
      source: "import",
    };
    return {
      ok: true,
      items: [...items, created],
      hidden,
      changed: true,
      status: "queued",
      item: created,
    };
  }

  if (op.action !== "add") return { ok: false, error: "Invalid action" };
  if (!isSource(op.source)) return { ok: false, error: "Invalid source" };
  const note = takeNote(op.note);
  if (!note.ok) return note;
  const raw =
    typeof op.url === "string" && op.url.trim()
      ? op.url
      : typeof op.text === "string"
        ? op.text
        : "";
  const parsed = parseIgUrl(raw);
  if (!parsed) return { ok: false, error: "No Instagram post or reel link found." };

  const opened = without(hidden, parsed.id);
  const index = items.findIndex((item) => item.id === parsed.id);
  if (index >= 0) {
    const current = items[index];
    const nextNote = note.note ? note.note : current.note;
    if (nextNote === current.note && !opened.changed) {
      return { ok: true, items, hidden, changed: false, status: "updated", item: current };
    }
    const next = items.slice();
    const updated: IgQueueItem = { ...current, note: nextNote };
    next[index] = updated;
    return {
      ok: true,
      items: next,
      hidden: opened.hidden,
      changed: true,
      status: "updated",
      item: updated,
    };
  }

  if (items.length >= IG_MAX_ITEMS) return { ok: false, error: "The Instagram queue is full" };
  const created: IgQueueItem = {
    id: parsed.id,
    url: parsed.url,
    kind: parsed.kind,
    note: note.note,
    shared_at: canonicalLikedAt(undefined, nowMs),
    source: op.source,
  };
  return {
    ok: true,
    items: [...items, created],
    hidden: opened.hidden,
    changed: true,
    status: "queued",
    item: created,
  };
}

/**
 * Add, update a note, or hide. Validation failures leave the queue untouched.
 * Re-sharing an id removes it from hidden.
 */
export function applyIgOps(current: IgQueueState, ops: IgQueueOp[], nowMs: number = Date.now()): IgQueueApply {
  let items = current.items.slice();
  let hidden = current.hidden.slice();
  let changed = false;
  let status: IgQueueStatus = "updated";
  let item: IgQueueItem | null = null;

  for (const op of ops) {
    const step = applyOne(items, hidden, op, nowMs);
    if (!step.ok) return step;
    items = step.items;
    hidden = step.hidden;
    changed = changed || step.changed;
    status = step.status;
    item = step.item;
  }

  return { ok: true, items, hidden, changed, status, item };
}
