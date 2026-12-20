import { describe, expect, it } from "vitest";
import {
  IG_MAX_HIDDEN,
  IG_MAX_ITEMS,
  IG_QUEUE_NOTE,
  applyIgOps,
  parseIgQueue,
  serializeIgQueue,
  type IgQueueItem,
  type IgQueueState,
} from "@/lib/igQueue";

const NOW = Date.parse("2026-12-10T05:00:00.000Z");
const REEL = "https://www.instagram.com/reel/AbCdEf123/?igsh=1";

function item(partial: Partial<IgQueueItem> & Pick<IgQueueItem, "id">): IgQueueItem {
  return {
    url: `https://www.instagram.com/p/${partial.id}/`,
    kind: "p",
    note: "",
    shared_at: "2026-12-01T00:00:00.000Z",
    source: "paste",
    ...partial,
  };
}

function empty(): IgQueueState {
  return { items: [], hidden: [] };
}

describe("parseIgQueue", () => {
  it("accepts a bare array, fills a missing hidden list, and drops malformed rows", () => {
    const parsed = parseIgQueue(
      JSON.stringify([
        item({ id: "AbCdEf123", note: " keep " }),
        { id: "nope", url: "x" },
        item({ id: "AbCdEf123", note: "second" }),
        { id: "ZZZZZZnotreal", url: "https://www.instagram.com/p/ZZZZZZnotreal/", kind: "p", source: "nope", shared_at: "2026-12-01T00:00:00.000Z", note: "" },
      ])
    );
    expect(parsed).toEqual({
      items: [item({ id: "AbCdEf123", note: "keep" })],
      hidden: [],
    });
  });

  it("returns null for corrupt JSON and a bad hidden list", () => {
    expect(parseIgQueue("{")).toBeNull();
    expect(parseIgQueue(JSON.stringify({ items: {} }))).toBeNull();
    expect(parseIgQueue(JSON.stringify({ items: [], hidden: "nope" }))).toBeNull();
  });

  it("serialises version, note, items, and hidden with two-space JSON", () => {
    const state = { items: [item({ id: "AbCdEf123" })], hidden: ["ZZZZZZnotreal"] };
    const raw = serializeIgQueue(state);
    expect(raw).toContain("\n  \"version\": 1");
    expect(raw).toContain(IG_QUEUE_NOTE);
    expect(parseIgQueue(raw)).toEqual(state);
  });
});

describe("applyIgOps", () => {
  it("queues a new post and dedupes a repeat without moving shared_at", () => {
    const first = applyIgOps(empty(), [{ action: "add", url: REEL, note: "  first ", source: "paste" }], NOW);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.status).toBe("queued");
    expect(first.item).toMatchObject({
      id: "AbCdEf123",
      url: "https://www.instagram.com/reel/AbCdEf123/",
      kind: "reel",
      note: "first",
      shared_at: "2026-12-10T05:00:00.000Z",
      source: "paste",
    });

    const again = applyIgOps(first, [{ action: "add", text: `see ${REEL}`, source: "shortcut" }], NOW + 60_000);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.status).toBe("updated");
    expect(again.changed).toBe(false);
    expect(again.item?.shared_at).toBe("2026-12-10T05:00:00.000Z");
    expect(again.item?.note).toBe("first");
    expect(again.item?.source).toBe("paste");

    const noted = applyIgOps(again, [{ action: "add", url: REEL, note: "updated note", source: "paste" }], NOW);
    expect(noted.ok).toBe(true);
    if (!noted.ok) return;
    expect(noted.status).toBe("updated");
    expect(noted.item?.note).toBe("updated note");
    expect(noted.item?.shared_at).toBe("2026-12-10T05:00:00.000Z");
  });

  it("un-hides a re-shared id and hides a removal, including an imported id", () => {
    const queued = applyIgOps(empty(), [{ action: "add", url: REEL, source: "android" }], NOW);
    if (!queued.ok) throw new Error("queue");
    const removed = applyIgOps(queued, [{ action: "remove", id: "AbCdEf123" }], NOW);
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.items).toEqual([]);
    expect(removed.hidden).toEqual(["AbCdEf123"]);
    expect(removed.status).toBe("removed");

    const again = applyIgOps(removed, [{ action: "remove", id: "AbCdEf123" }], NOW);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.changed).toBe(false);
    expect(again.hidden).toEqual(["AbCdEf123"]);

    const restored = applyIgOps(again, [{ action: "add", url: REEL, source: "paste" }], NOW + 1000);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.hidden).toEqual([]);
    expect(restored.status).toBe("queued");
    expect(restored.item?.shared_at).toBe("2026-12-10T05:00:01.000Z");

    const imported = applyIgOps(empty(), [{ action: "remove", id: "DgqPiAtkqjz" }], NOW);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.hidden).toEqual(["DgqPiAtkqjz"]);
  });

  it("sets a note and appends an import stub when the id is not queued", () => {
    const state = { items: [item({ id: "AbCdEf123", note: "old" })], hidden: [] };
    const updated = applyIgOps(state, [{ action: "note", id: "AbCdEf123", note: " new " }], NOW);
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.item?.note).toBe("new");
    expect(updated.item?.shared_at).toBe("2026-12-01T00:00:00.000Z");

    const missing = applyIgOps(state, [{ action: "note", id: "DgqPiAtkqjz", note: "imported" }], NOW);
    expect(missing.ok).toBe(false);

    const created = applyIgOps(
      state,
      [{ action: "note", id: "DgqPiAtkqjz", note: "imported", url: "https://www.instagram.com/p/DgqPiAtkqjz/?igsh=1" }],
      NOW
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.status).toBe("queued");
    expect(created.item).toMatchObject({
      id: "DgqPiAtkqjz",
      source: "import",
      note: "imported",
      kind: "p",
      url: "https://www.instagram.com/p/DgqPiAtkqjz/",
    });

    const mismatch = applyIgOps(
      state,
      [{ action: "note", id: "DgqPiAtkqjz", note: "x", url: "https://www.instagram.com/p/AbCdEf123/" }],
      NOW
    );
    expect(mismatch).toMatchObject({ ok: false });
  });

  it("refuses notes, ids, and lists past the limits", () => {
    const state = { items: [item({ id: "AbCdEf123" })], hidden: [] };
    expect(applyIgOps(state, [{ action: "add", url: REEL, note: "x".repeat(501), source: "paste" }], NOW)).toMatchObject({
      ok: false,
      error: "Note is too long",
    });
    expect(state.items[0].note).toBe("");
    expect(applyIgOps(state, [{ action: "remove", id: "bad id" }], NOW)).toMatchObject({ ok: false, error: "Invalid id" });
    expect(applyIgOps(state, [{ action: "add", text: "https://example.com/p/AbCdEf123", source: "paste" }], NOW)).toMatchObject({
      ok: false,
      error: "No Instagram post or reel link found.",
    });

    const full: IgQueueState = {
      items: Array.from({ length: IG_MAX_ITEMS }, (_, index) => item({ id: `a${String(index).padStart(5, "0")}` })),
      hidden: [],
    };
    expect(applyIgOps(full, [{ action: "add", url: REEL, source: "paste" }], NOW)).toMatchObject({
      ok: false,
      error: "The Instagram queue is full",
    });
    expect(full.items).toHaveLength(IG_MAX_ITEMS);

    const hiddenFull: IgQueueState = {
      items: [],
      hidden: Array.from({ length: IG_MAX_HIDDEN }, (_, index) => `h${String(index).padStart(5, "0")}`),
    };
    expect(applyIgOps(hiddenFull, [{ action: "remove", id: "AbCdEf123" }], NOW)).toMatchObject({
      ok: false,
      error: "The hidden list is full",
    });
    expect(hiddenFull.hidden).toHaveLength(IG_MAX_HIDDEN);
  });
});
