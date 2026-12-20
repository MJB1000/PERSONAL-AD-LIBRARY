import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAdsCatalog } from "@/lib/data";
import {
  DOWNVOTED_BACKUP_PATH,
  DOWNVOTED_BLOB_PATH,
  DOWNVOTE_GRACE_MS,
  parseDownvotedFile,
} from "@/lib/downvotes";
import {
  purgeExpiredDownvotes,
  readDownvotedSnapshot,
  recordDownvote,
  recordDownvotes,
  resetDownvotePurgeForTests,
  restoreDownvote,
  restoreDownvotes,
} from "@/lib/downvotedAdsStore";
import { REMOVED_ADS_BLOB_PATH, blobKeysForAd } from "@/lib/removals";
import { installFakeR2, type FakeR2 } from "./fakeR2";

describe("downvoted ads in fake R2", () => {
  let fake: FakeR2;
  let restore: () => void;

  beforeEach(() => {
    resetDownvotePurgeForTests();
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
    resetDownvotePurgeForTests();
  });

  it("writes a backup and does not reset the clock", async () => {
    const at = "2026-10-08T00:00:00.000Z";
    const first = await recordDownvote("nobiggie", "1", at, Date.parse(at));
    expect(first).toEqual({ already: false, downvoted_at: at });
    const backup = parseDownvotedFile(fake.objects.get(DOWNVOTED_BACKUP_PATH)?.body ?? "");
    const primary = parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "");
    expect(backup).toEqual(primary);
    const again = await recordDownvote("nobiggie", "1", "2026-10-08T12:00:00.000Z", Date.parse("2026-10-08T12:00:00.000Z"));
    expect(again.already).toBe(true);
    expect(again.downvoted_at).toBe(at);
  });

  it("writes every variant in one object after a burst of conflicts", async () => {
    fake.failPuts = 8;
    const at = "2026-10-08T00:00:00.000Z";
    const saved = await recordDownvotes("tradie", ["1", "2", "3"], at, Date.parse(at));
    expect(saved).toEqual({ already: false, downvoted_at: at });
    const rows = parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "");
    expect(rows).toEqual([
      { brand_slug: "tradie", ad_id: "1", downvoted_at: at },
      { brand_slug: "tradie", ad_id: "2", downvoted_at: at },
      { brand_slug: "tradie", ad_id: "3", downvoted_at: at },
    ]);
    expect(await restoreDownvotes("tradie", ["1", "2", "3"])).toEqual({ restored: true });
    expect(parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "")).toEqual([]);
  });

  it("retries a conflict and restores", async () => {
    fake.failPuts = 1;
    const saved = await recordDownvote("fxd", "9", "2026-10-08T00:00:00.000Z");
    expect(saved.already).toBe(false);
    expect(await restoreDownvote("fxd", "9")).toEqual({ restored: true });
    expect(await restoreDownvote("fxd", "9")).toEqual({ restored: false });
    const items = parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "");
    expect(items).toEqual([]);
  });

  it("rebuilds a corrupt primary from the backup", async () => {
    await recordDownvote("nobiggie", "1", "2026-10-08T00:00:00.000Z");
    fake.seed(DOWNVOTED_BLOB_PATH, "not-json");
    const snapshot = await readDownvotedSnapshot();
    expect(snapshot.source).toBe("backup");
    expect(snapshot.items.map((item) => item.ad_id)).toEqual(["1"]);
    const repaired = parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "");
    expect(repaired?.map((item) => item.ad_id)).toEqual(["1"]);
  });

  it("reports corrupt when both copies are unreadable and does not wipe them on read", async () => {
    fake.seed(DOWNVOTED_BLOB_PATH, "nope");
    fake.seed(DOWNVOTED_BACKUP_PATH, "also-nope");
    const snapshot = await readDownvotedSnapshot();
    expect(snapshot).toMatchObject({ source: "corrupt", items: [] });
    expect(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body).toBe("nope");
  });

  it("never deletes media younger than 24h and deletes once the grace has passed", async () => {
    const catalog = await readAdsCatalog();
    const ad = catalog[0];
    const keys = blobKeysForAd(ad);
    for (const key of keys) fake.seed(key, "media");
    const atMs = Date.parse("2026-10-01T00:00:00.000Z");
    await recordDownvote(ad.brand_slug, ad.ad_id, new Date(atMs).toISOString(), atMs);

    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const young = await purgeExpiredDownvotes(atMs + DOWNVOTE_GRACE_MS - 1);
    expect(young.deleted).toEqual([]);
    for (const key of keys) expect(fake.objects.has(key)).toBe(true);
    expect(fake.objects.has(REMOVED_ADS_BLOB_PATH)).toBe(false);
    expect(log.mock.calls.some((call) => String(call[0]).includes("purge-downvoted"))).toBe(false);

    const old = await purgeExpiredDownvotes(atMs + DOWNVOTE_GRACE_MS);
    expect(old.deleted).toHaveLength(1);
    expect(old.deleted[0]).toMatchObject({
      brand_slug: ad.brand_slug,
      ad_id: ad.ad_id,
      downvoted_at: new Date(atMs).toISOString(),
    });
    for (const key of keys) expect(fake.objects.has(key)).toBe(false);
    const removed = fake.objects.get(REMOVED_ADS_BLOB_PATH)?.body ?? "";
    expect(removed).toContain(ad.ad_id);
    const left = parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "");
    expect(left).toEqual([]);
    expect(log.mock.calls.some((call) => String(call[0]).includes('"event":"purge-downvoted"'))).toBe(true);
    log.mockRestore();
  });

  it("returns before deleting when the time budget is already spent", async () => {
    const catalog = await readAdsCatalog();
    const picks = catalog.slice(0, 3);
    const atMs = Date.parse("2026-10-01T00:00:00.000Z");
    for (const ad of picks) {
      await recordDownvote(ad.brand_slug, ad.ad_id, new Date(atMs).toISOString(), atMs);
    }
    const before = fake.objects.size;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await purgeExpiredDownvotes(atMs + DOWNVOTE_GRACE_MS, { budgetMs: 0 });
    expect(result.deleted).toEqual([]);
    expect(result.deferred).toBe(3);
    expect(fake.objects.size).toBe(before);
    expect(log.mock.calls.some((call) => String(call[0]).includes('"event":"purge-downvoted"'))).toBe(
      false
    );
    log.mockRestore();
  });
});
