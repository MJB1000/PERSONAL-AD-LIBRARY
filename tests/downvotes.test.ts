import { describe, expect, it } from "vitest";
import {
  DOWNVOTE_GRACE_MS,
  canonicalDownvotedAt,
  deletionCountdown,
  filterDownvotedAds,
  isDueForDeletion,
  parseDownvotedFile,
  serializeDownvotedFile,
  withDownvote,
  withVariantDownvote,
  withoutDownvote,
  withoutDownvotes,
  withoutMatchingDownvotes,
} from "@/lib/downvotes";
import { replayPlan } from "@/lib/deviceDownvotes";
import { isR2Conflict } from "@/lib/r2";

const NOW = Date.parse("2026-10-08T00:00:00.000Z");

describe("downvote list helpers", () => {
  it("deletes at 24h and not a millisecond earlier", () => {
    const at = new Date(NOW - DOWNVOTE_GRACE_MS).toISOString();
    expect(isDueForDeletion(at, NOW - 1)).toBe(false);
    expect(isDueForDeletion(at, NOW)).toBe(true);
    expect(isDueForDeletion("not-a-date", NOW)).toBe(false);
    expect(isDueForDeletion(new Date(NOW + 60_000).toISOString(), NOW)).toBe(false);
  });

  it("records every size in one update and keeps the earliest clock", () => {
    const existing = [
      {
        brand_slug: "tradie",
        ad_id: "b",
        downvoted_at: "2026-10-01T00:00:00.000Z",
      },
    ];
    const merged = withVariantDownvote(
      existing,
      "tradie",
      ["a", "b", "c", "a"],
      "2026-10-08T00:00:00.000Z"
    );
    expect(merged.changed).toBe(true);
    expect(merged.already).toBe(true);
    expect(merged.downvoted_at).toBe("2026-10-01T00:00:00.000Z");
    expect(merged.downvoted).toEqual([
      {
        brand_slug: "tradie",
        ad_id: "b",
        downvoted_at: "2026-10-01T00:00:00.000Z",
      },
      {
        brand_slug: "tradie",
        ad_id: "a",
        downvoted_at: "2026-10-08T00:00:00.000Z",
      },
      {
        brand_slug: "tradie",
        ad_id: "c",
        downvoted_at: "2026-10-01T00:00:00.000Z",
      },
    ]);
    const cleared = withoutDownvotes(merged.downvoted, "tradie", ["a", "b", "c"]);
    expect(cleared.changed).toBe(true);
    expect(cleared.downvoted).toEqual([]);
  });

  it("treats R2's precondition error as a retryable conflict", () => {
    const err = new Error(
      "At least one of the pre-conditions you specified did not hold."
    );
    expect(isR2Conflict(err)).toBe(true);
  });

  it("keeps the original timestamp when the same ad is downvoted again", () => {
    const first = withDownvote([], "nobiggie", "1", "2026-10-01T00:00:00.000Z");
    const again = withDownvote(first.downvoted, "nobiggie", "1", "2026-10-07T00:00:00.000Z");
    expect(again.already).toBe(true);
    expect(again.downvoted_at).toBe("2026-10-01T00:00:00.000Z");
    expect(again.downvoted).toHaveLength(1);
  });

  it("round-trips, restores, and only drops a matching timestamp", () => {
    const raw = serializeDownvotedFile([
      {
        brand_slug: "nobiggie",
        ad_id: "1",
        downvoted_at: "2026-10-01T00:00:00.000Z",
      },
    ]);
    const parsed = parseDownvotedFile(raw) ?? [];
    const restored = withoutDownvote(parsed, "nobiggie", "1");
    expect(restored.changed).toBe(true);
    expect(restored.downvoted).toEqual([]);

    const kept = withoutMatchingDownvotes(parsed, [
      {
        brand_slug: "nobiggie",
        ad_id: "1",
        downvoted_at: "2026-10-02T00:00:00.000Z",
      },
    ]);
    expect(kept.changed).toBe(false);
    expect(filterDownvotedAds([{ brand_slug: "nobiggie", ad_id: "1" }, { brand_slug: "fxd", ad_id: "2" }], parsed).map((ad) => ad.ad_id)).toEqual(["2"]);
    expect(parseDownvotedFile("nope")).toBeNull();
  });

  it("rejects a client clock that would delete immediately or sit in the future", () => {
    expect(canonicalDownvotedAt("2020-01-01T00:00:00.000Z", NOW)).toBe(
      new Date(NOW).toISOString()
    );
    expect(canonicalDownvotedAt(new Date(NOW + 60 * 60 * 1000).toISOString(), NOW)).toBe(
      new Date(NOW).toISOString()
    );
    const recent = new Date(NOW - 60 * 60 * 1000).toISOString();
    expect(canonicalDownvotedAt(recent, NOW)).toBe(recent);
  });

  it("labels the time left", () => {
    const at = new Date(NOW - 7 * 60 * 60 * 1000).toISOString();
    expect(deletionCountdown(at, NOW)).toBe("deletes in 17h");
    expect(deletionCountdown(new Date(NOW - DOWNVOTE_GRACE_MS).toISOString(), NOW)).toBe(
      "deletes soon"
    );
  });

  it("rebuilds from this phone only when the server file is missing or corrupt", () => {
    const local = [
      { brandSlug: "nobiggie", adId: "1", downvotedAt: "2026-10-08T00:00:00.000Z" },
    ];
    expect(replayPlan("missing", local)).toEqual(local);
    expect(replayPlan("corrupt", local)).toEqual(local);
    expect(replayPlan("primary", local)).toEqual([]);
    expect(replayPlan("backup", local)).toEqual([]);
  });
});
