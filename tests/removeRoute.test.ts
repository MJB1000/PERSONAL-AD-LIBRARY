import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionToken } from "@/lib/auth";
import { getAds, readAdsCatalog } from "@/lib/data";
import {
  REMOVED_ADS_BLOB_PATH,
  blobKeysForAd,
  parseRemovedAdsFile,
  removedKey,
} from "@/lib/removals";
import { readRemovedAds, recordRemoval } from "@/lib/removedAdsStore";
import { installFakeR2, type FakeR2 } from "./fakeR2";

const authState = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () =>
      authState.cookie
        ? { name: "viewer_session", value: authState.cookie }
        : undefined,
  }),
}));

import { POST } from "@/app/api/ads/remove/route";

function setNodeEnv(value: string) {
  (process.env as Record<string, string | undefined>).NODE_ENV = value;
}

function post(body: unknown, raw = false) {
  return POST(
    new Request("http://localhost/api/ads/remove", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: raw && typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

describe("POST /api/ads/remove against fake R2", () => {
  let fake: FakeR2;
  let restore: () => void;

  beforeEach(() => {
    authState.cookie = undefined;
    delete process.env.VIEWER_PASSWORD;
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
    authState.cookie = undefined;
    delete process.env.VIEWER_PASSWORD;
    setNodeEnv("test");
  });

  it("rejects a bad body, an unsafe id, and an unknown ad without writing", async () => {
    expect((await post("{", true)).status).toBe(400);
    expect((await post({ brand_slug: "../x", ad_id: "1" })).status).toBe(400);
    expect(
      (await post({ brand_slug: "nobiggie", ad_id: "does-not-exist" })).status
    ).toBe(404);
    expect(fake.objects.size).toBe(0);
  });

  it("locks the route when production has no password", async () => {
    setNodeEnv("production");
    delete process.env.VIEWER_PASSWORD;
    const res = await post({ brand_slug: "nobiggie", ad_id: "1" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("VIEWER_PASSWORD"),
    });
    expect(fake.objects.size).toBe(0);
  });

  it("requires a valid viewer session when a password is set", async () => {
    process.env.VIEWER_PASSWORD = "test-password";
    const catalog = await readAdsCatalog();
    const ad = catalog[0];
    const denied = await post({ brand_slug: ad.brand_slug, ad_id: ad.ad_id });
    expect(denied.status).toBe(401);

    authState.cookie = sessionToken("test-password");
    const allowed = await post({ brand_slug: ad.brand_slug, ad_id: ad.ad_id });
    expect(allowed.status).toBe(200);
  });

  it("returns 503 when R2 is not configured and leaves the catalog alone", async () => {
    delete process.env.R2_BUCKET;
    const catalog = await readAdsCatalog();
    const ad = catalog[0];
    const res = await post({ brand_slug: ad.brand_slug, ad_id: ad.ad_id });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: "Media store is not configured.",
    });
    expect(fake.objects.size).toBe(0);
    const ads = await getAds();
    expect(ads.some((entry) => entry.ad_id === ad.ad_id)).toBe(true);
  });

  it("records the denylist, deletes that ad's media, and hides it on load", async () => {
    const catalog = await readAdsCatalog();
    const ad = catalog[0];
    const other = catalog[1];
    const keys = blobKeysForAd(ad);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) fake.seed(key, "media");
    fake.seed(`${ad.brand_slug}/${ad.ad_id}/extra.bin`, "extra");
    fake.seed(`${other.brand_slug}/${other.ad_id}/poster.jpg`, "keep");

    const res = await post({ brand_slug: ad.brand_slug, ad_id: ad.ad_id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      already: boolean;
      media_deleted: number;
    };
    expect(body.ok).toBe(true);
    expect(body.already).toBe(false);
    expect(body.media_deleted).toBe(keys.length + 1);

    for (const key of keys) expect(fake.objects.has(key)).toBe(false);
    expect(fake.objects.has(`${ad.brand_slug}/${ad.ad_id}/extra.bin`)).toBe(false);
    expect(fake.objects.has(`${other.brand_slug}/${other.ad_id}/poster.jpg`)).toBe(
      true
    );

    const denylist = fake.objects.get(REMOVED_ADS_BLOB_PATH);
    expect(denylist).toBeTruthy();
    const removed = parseRemovedAdsFile(denylist?.body ?? "");
    expect(removed?.map((entry) => removedKey(entry.brand_slug, entry.ad_id))).toEqual([
      removedKey(ad.brand_slug, ad.ad_id),
    ]);

    const visible = await getAds();
    expect(visible.some((entry) => entry.ad_id === ad.ad_id)).toBe(false);
    expect(visible.some((entry) => entry.ad_id === other.ad_id)).toBe(true);

    const again = await post({ brand_slug: ad.brand_slug, ad_id: ad.ad_id });
    expect(again.status).toBe(200);
    expect((await again.json()) as { already: boolean }).toMatchObject({
      already: true,
    });
  });

  it("retries a conditional write conflict and still stores both removals", async () => {
    const catalog = await readAdsCatalog();
    fake.failPuts = 1;
    const retried = await recordRemoval(catalog[0].brand_slug, catalog[0].ad_id);
    expect(retried.already).toBe(false);

    const [first, second] = [catalog[1], catalog[2]];
    const parallel = await Promise.all([
      post({ brand_slug: first.brand_slug, ad_id: first.ad_id }),
      post({ brand_slug: second.brand_slug, ad_id: second.ad_id }),
    ]);
    expect(parallel.map((res) => res.status)).toEqual([200, 200]);
    const removed = parseRemovedAdsFile(
      fake.objects.get(REMOVED_ADS_BLOB_PATH)?.body ?? ""
    );
    const keys = new Set(
      removed?.map((entry) => removedKey(entry.brand_slug, entry.ad_id))
    );
    expect(keys.has(removedKey(first.brand_slug, first.ad_id))).toBe(true);
    expect(keys.has(removedKey(second.brand_slug, second.ad_id))).toBe(true);
  });

  it("still deletes catalog media when listing fails, and reports the error", async () => {
    const catalog = await readAdsCatalog();
    const ad = catalog[0];
    for (const key of blobKeysForAd(ad)) fake.seed(key, "media");
    fake.listError = "listing failed";
    const res = await post({ brand_slug: ad.brand_slug, ad_id: ad.ad_id });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; media_error: string | null };
    expect(body.ok).toBe(true);
    expect(body.media_error).toContain("listing failed");
    for (const key of blobKeysForAd(ad)) expect(fake.objects.has(key)).toBe(false);
  });

  it("keeps serving the catalog when the denylist object is unreadable", async () => {
    fake.seed(REMOVED_ADS_BLOB_PATH, "not-json");
    const removed = await readRemovedAds();
    expect(removed).toEqual([]);
    const catalog = await readAdsCatalog();
    const ads = await getAds();
    expect(ads.length).toBe(catalog.length);

    const ad = catalog[0];
    const res = await post({ brand_slug: ad.brand_slug, ad_id: ad.ad_id });
    expect(res.status).toBe(502);
  });
});
