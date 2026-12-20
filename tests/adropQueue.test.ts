import { describe, expect, it } from "vitest";
import {
  ADROP_NOTE_MAX,
  ADROP_QUEUE_NOTE,
  applyAdropOps,
  parseAdropQueue,
  serializeAdropQueue,
} from "@/lib/adropQueue";

const NOW = Date.parse("2026-12-10T01:00:00.000Z");

describe("AD DROP queue ops", () => {
  it("queues, updates a note, and re-queues a sent item", () => {
    const first = applyAdropOps(
      [],
      [
        {
          action: "queue",
          ad_id: "1173331721045774",
          brand: "hexclad",
          brand_name: "HexClad",
          note: " first ",
        },
      ],
      NOW
    );
    expect(first.changed).toBe(true);
    expect(first.items[0]).toMatchObject({
      ad_id: "1173331721045774",
      brand: "hexclad",
      brand_name: "HexClad",
      note: "first",
      status: "queued",
      queued_at: "2026-12-10T01:00:00.000Z",
    });
    expect(first.items[0]?.sent_at).toBeUndefined();

    const updated = applyAdropOps(
      first.items,
      [
        {
          action: "queue",
          ad_id: "1173331721045774",
          brand: "hexclad",
          brand_name: "HexClad",
          note: "revised",
        },
      ],
      NOW + 60_000
    );
    expect(updated.items[0]?.note).toBe("revised");
    expect(updated.items[0]?.queued_at).toBe("2026-12-10T01:00:00.000Z");

    const sent = [{ ...updated.items[0]!, status: "sent" as const, sent_at: "2026-12-10T02:00:00.000Z" }];
    const again = applyAdropOps(
      sent,
      [
        {
          action: "queue",
          ad_id: "1173331721045774",
          brand: "hexclad",
          brand_name: "HexClad",
          note: "once more",
        },
      ],
      NOW + 120_000
    );
    expect(again.items[0]).toMatchObject({
      status: "queued",
      note: "once more",
      queued_at: "2026-12-10T01:02:00.000Z",
    });
    expect(again.items[0]?.sent_at).toBeUndefined();
  });

  it("unqueues a queued item and leaves a sent item", () => {
    const queued = applyAdropOps(
      [],
      [{ action: "queue", ad_id: "1508085521062264", brand: "blundstone", brand_name: "Blundstone", note: "" }],
      NOW
    ).items;
    const removed = applyAdropOps(queued, [{ action: "unqueue", ad_id: "1508085521062264" }], NOW);
    expect(removed.items).toEqual([]);

    const sent = queued.map((item) => ({ ...item, status: "sent" as const, sent_at: "2026-12-10T03:00:00.000Z" }));
    const kept = applyAdropOps(sent, [{ action: "unqueue", ad_id: "1508085521062264" }], NOW);
    expect(kept.changed).toBe(false);
    expect(kept.items).toHaveLength(1);
    expect(kept.reported).toEqual([{ ad_id: "1508085521062264", reason: "sent" }]);
    expect(applyAdropOps(queued, [{ action: "unqueue", ad_id: "missing-ad" }], NOW).reported).toEqual([
      { ad_id: "missing-ad", reason: "missing" },
    ]);
  });

  it("rejects unsafe keys and notes over 500 characters", () => {
    const long = "n".repeat(ADROP_NOTE_MAX + 1);
    const result = applyAdropOps(
      [],
      [
        { action: "queue", ad_id: "../nope", brand: "hexclad", brand_name: "HexClad", note: "x" },
        { action: "queue", ad_id: "1173331721045774", brand: "hexclad", brand_name: "HexClad", note: long },
      ],
      NOW
    );
    expect(result.items).toEqual([]);
    expect(result.reported.map((row) => row.reason)).toEqual(["invalid", "invalid"]);
    const edge = "n".repeat(ADROP_NOTE_MAX);
    const ok = applyAdropOps(
      [],
      [{ action: "queue", ad_id: "1173331721045774", brand: "hexclad", brand_name: "HexClad", note: edge }],
      NOW
    );
    expect(ok.items[0]?.note).toHaveLength(ADROP_NOTE_MAX);
  });

  it("parses a file or a bare array and serializes two-space JSON", () => {
    const raw = serializeAdropQueue([
      {
        ad_id: "1173331721045774",
        brand: "hexclad",
        brand_name: "HexClad",
        note: "keep",
        queued_at: "2026-12-10T01:00:00.000Z",
        status: "queued",
      },
    ]);
    expect(raw).toContain(`\n  "note": ${JSON.stringify(ADROP_QUEUE_NOTE)}`);
    expect(raw).toContain("\n    ");
    expect(parseAdropQueue(raw)?.[0]?.note).toBe("keep");
    const bare = parseAdropQueue(
      JSON.stringify([
        {
          ad_id: "1508085521062264",
          brand: "blundstone",
          brand_name: "Blundstone",
          note: "",
          queued_at: "2026-12-10T01:00:00.000Z",
          status: "sent",
          sent_at: "2026-12-10T04:00:00.000Z",
        },
      ])
    );
    expect(bare?.[0]).toMatchObject({ status: "sent", sent_at: "2026-12-10T04:00:00.000Z" });
    expect(parseAdropQueue("nope")).toBeNull();
    expect(parseAdropQueue('{"items":"no"}')).toBeNull();
  });
});
