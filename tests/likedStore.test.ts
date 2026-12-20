import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LIKED_BACKUP_PATH,
  LIKED_BLOB_PATH,
  parseLikedFile,
} from "@/lib/likes";
import { applyLikedBatch, readLikedSnapshot } from "@/lib/likedAdsStore";
import { installFakeR2, type FakeR2 } from "./fakeR2";

describe("liked ads in fake R2", () => {
  let fake: FakeR2;
  let restore: () => void;

  beforeEach(() => {
    process.env.R2_ACCOUNT_ID = "test-account";
    process.env.R2_ACCESS_KEY_ID = "test-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret";
    process.env.R2_BUCKET = "test-bucket";
    const installed = installFakeR2();
    fake = installed.fake;
    restore = () => installed.spy.mockRestore();
  });

  afterEach(() => {
    restore();
  });

  it("writes a batch once and keeps a backup", async () => {
    const liked = await applyLikedBatch([
      { action: "like", brand_slug: "nobiggie", ad_id: "1", liked_at: "2026-12-08T00:00:00.000Z" },
      { action: "like", brand_slug: "fxd", ad_id: "2", liked_at: "2026-12-08T01:00:00.000Z" },
    ]);
    expect(liked.map((item) => item.ad_id)).toEqual(["2", "1"]);
    const primary = parseLikedFile(fake.objects.get(LIKED_BLOB_PATH)?.body ?? "");
    const backup = parseLikedFile(fake.objects.get(LIKED_BACKUP_PATH)?.body ?? "");
    expect(backup).toEqual(primary);
    const etag = fake.objects.get(LIKED_BLOB_PATH)?.etag;
    const again = await applyLikedBatch([
      { action: "like", brand_slug: "nobiggie", ad_id: "1", liked_at: "2026-12-09T00:00:00.000Z" },
    ]);
    expect(again.find((item) => item.ad_id === "1")?.liked_at).toBe("2026-12-08T00:00:00.000Z");
    expect(fake.objects.get(LIKED_BLOB_PATH)?.etag).toBe(etag);
  });

  it("retries a conflict and can unlike", async () => {
    fake.failPuts = 1;
    await applyLikedBatch([
      { action: "like", brand_slug: "fxd", ad_id: "9", liked_at: "2026-10-08T00:00:00.000Z" },
    ]);
    const cleared = await applyLikedBatch([
      { action: "unlike", brand_slug: "fxd", ad_id: "9" },
    ]);
    expect(cleared).toEqual([]);
  });

  it("rebuilds a corrupt primary from the backup and refuses to wipe a fully corrupt list", async () => {
    await applyLikedBatch([
      { action: "like", brand_slug: "nobiggie", ad_id: "1", liked_at: "2026-10-08T00:00:00.000Z" },
    ]);
    fake.seed(LIKED_BLOB_PATH, "not-json");
    const snapshot = await readLikedSnapshot();
    expect(snapshot.source).toBe("backup");
    expect(snapshot.items.map((item) => item.ad_id)).toEqual(["1"]);

    fake.seed(LIKED_BLOB_PATH, "nope");
    fake.seed(LIKED_BACKUP_PATH, "also-nope");
    await expect(
      applyLikedBatch([{ action: "like", brand_slug: "fxd", ad_id: "2" }])
    ).rejects.toThrow(/unreadable/);
    expect(fake.objects.get(LIKED_BLOB_PATH)?.body).toBe("nope");
  });
});
