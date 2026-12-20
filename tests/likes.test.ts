import { describe, expect, it } from "vitest";
import {
  applyLikeOps,
  coalesceLikeOps,
  parseLikedFile,
  planLikeSync,
  serializeLikedFile,
} from "@/lib/likes";

describe("liked list", () => {
  it("parses a file and keeps the first timestamp", () => {
    const raw = serializeLikedFile([
      { brand_slug: "fxd", ad_id: "2", liked_at: "2026-10-08T00:00:00.000Z" },
    ]);
    expect(parseLikedFile(raw)?.map((item) => item.ad_id)).toEqual(["2"]);
    const again = applyLikeOps(parseLikedFile(raw) ?? [], [
      { action: "like", brand_slug: "fxd", ad_id: "2", liked_at: "2026-10-09T00:00:00.000Z" },
      { action: "like", brand_slug: "nobiggie", ad_id: "1", liked_at: "2026-10-07T00:00:00.000Z" },
    ]);
    expect(again.changed).toBe(true);
    expect(again.liked.find((item) => item.ad_id === "2")?.liked_at).toBe(
      "2026-10-08T00:00:00.000Z"
    );
  });

  it("coalesces a like and unlike in one batch", () => {
    const ops = coalesceLikeOps([
      { action: "like", brand_slug: "fxd", ad_id: "2", liked_at: "2026-10-08T00:00:00.000Z" },
      { action: "unlike", brand_slug: "fxd", ad_id: "2" },
      { action: "like", brand_slug: "nobiggie", ad_id: "1" },
    ]);
    expect(ops).toEqual([
      { action: "unlike", brand_slug: "fxd", ad_id: "2" },
      { action: "like", brand_slug: "nobiggie", ad_id: "1" },
    ]);
  });

  it("merges local likes once, then trusts the server plus the outbox", () => {
    const server = [
      { brand_slug: "fxd", ad_id: "9", liked_at: "2026-10-01T00:00:00.000Z" },
    ];
    const first = planLikeSync({
      server,
      localUps: [{ brand_slug: "nobiggie", ad_id: "1" }],
      outbox: [],
      merged: false,
    });
    expect(first.ops.map((op) => op.ad_id)).toEqual(["1"]);
    expect(first.liked.map((item) => item.ad_id).sort()).toEqual(["1", "9"]);

    const later = planLikeSync({
      server,
      localUps: [{ brand_slug: "nobiggie", ad_id: "1" }],
      outbox: [{ action: "unlike", brand_slug: "fxd", ad_id: "9" }],
      merged: true,
    });
    expect(later.liked.map((item) => item.ad_id)).toEqual([]);
    expect(later.ops).toEqual([{ action: "unlike", brand_slug: "fxd", ad_id: "9" }]);
  });

  it("rejects a corrupt document", () => {
    expect(parseLikedFile("nope")).toBeNull();
    expect(parseLikedFile('{"liked":"no"}')).toBeNull();
  });
});
