import { PutObjectCommand } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionToken } from "@/lib/auth";
import { readAdsCatalog } from "@/lib/data";
import { DOWNVOTED_BLOB_PATH, parseDownvotedFile } from "@/lib/downvotes";
import { readVariantIndex, siblingIds } from "@/lib/variantGroups";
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

import { POST as downvote } from "@/app/api/ads/downvote/route";
import { POST as restore } from "@/app/api/ads/restore/route";
import { GET as purge } from "@/app/api/cron/purge-downvoted/route";

function setNodeEnv(value: string) {
  (process.env as Record<string, string | undefined>).NODE_ENV = value;
}

function post(path: string, body: unknown) {
  const handler = path.endsWith("restore") ? restore : downvote;
  return handler(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

describe("downvote and restore routes", () => {
  let fake: FakeR2;
  let puts: () => number;
  let restoreSpy: () => void;

  beforeEach(() => {
    authState.cookie = undefined;
    delete process.env.VIEWER_PASSWORD;
    delete process.env.CRON_SECRET;
    process.env.R2_ACCOUNT_ID = "test-account";
    process.env.R2_ACCESS_KEY_ID = "test-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret";
    process.env.R2_BUCKET = "test-bucket";
    const installed = installFakeR2();
    fake = installed.fake;
    puts = () =>
      installed.spy.mock.calls.filter((call) => {
        const command = call[0] as { input?: { Key?: string } };
        return command instanceof PutObjectCommand && command.input?.Key === DOWNVOTED_BLOB_PATH;
      }).length;
    restoreSpy = () => installed.spy.mockRestore();
  });

  afterEach(() => {
    restoreSpy();
    authState.cookie = undefined;
    delete process.env.VIEWER_PASSWORD;
    delete process.env.CRON_SECRET;
    setNodeEnv("test");
  });

  it("records a downvote idempotently and restores it", async () => {
    const ad = (await readAdsCatalog())[0];
    const body = { brand_slug: ad.brand_slug, ad_id: ad.ad_id, downvoted_at: "2026-12-08T01:00:00.000Z" };
    const first = await post("/api/ads/downvote", body);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, already: false });
    const second = await post("/api/ads/downvote", {
      ...body,
      downvoted_at: "2026-12-08T05:00:00.000Z",
    });
    expect(await second.json()).toMatchObject({
      ok: true,
      already: true,
      downvoted_at: "2026-12-08T01:00:00.000Z",
    });
    const rows = parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "");
    expect(rows).toHaveLength(1);

    const back = await post("/api/ads/restore", body);
    expect(back.status).toBe(200);
    expect(parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "")).toEqual([]);
  });

  it("records every size of a grouped creative in one write", async () => {
    const catalog = await readAdsCatalog();
    const index = readVariantIndex();
    const ad = catalog.find((entry) => {
      const ids = siblingIds(index, entry.brand_slug, entry.ad_id).filter((id) =>
        catalog.some((item) => item.brand_slug === entry.brand_slug && item.ad_id === id)
      );
      return ids.length > 1;
    });
    expect(ad).toBeTruthy();
    const ids = siblingIds(index, ad!.brand_slug, ad!.ad_id).filter((id) =>
      catalog.some((item) => item.brand_slug === ad!.brand_slug && item.ad_id === id)
    );
    const before = puts();
    const at = "2026-12-08T01:00:00.000Z";
    const first = await post("/api/ads/downvote", {
      brand_slug: ad!.brand_slug,
      ad_id: ad!.ad_id,
      downvoted_at: at,
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, already: false, downvoted_at: at });
    expect(puts() - before).toBe(1);
    const rows = parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "") ?? [];
    expect(rows.map((row) => row.ad_id).sort()).toEqual([...ids].sort());
    expect(new Set(rows.map((row) => row.downvoted_at))).toEqual(new Set([at]));

    const againBefore = puts();
    const second = await post("/api/ads/downvote", {
      brand_slug: ad!.brand_slug,
      ad_id: ids.find((id) => id !== ad!.ad_id),
      downvoted_at: "2026-12-08T05:00:00.000Z",
    });
    expect(await second.json()).toMatchObject({ ok: true, already: true, downvoted_at: at });
    expect(puts() - againBefore).toBe(0);

    const back = await post("/api/ads/restore", {
      brand_slug: ad!.brand_slug,
      ad_id: ad!.ad_id,
    });
    expect(back.status).toBe(200);
    expect(parseDownvotedFile(fake.objects.get(DOWNVOTED_BLOB_PATH)?.body ?? "")).toEqual([]);
  });

  it("locks downvote in production without a password and rejects a bad id", async () => {
    setNodeEnv("production");
    delete process.env.VIEWER_PASSWORD;
    const ad = (await readAdsCatalog())[0];
    expect((await post("/api/ads/downvote", { brand_slug: ad.brand_slug, ad_id: ad.ad_id })).status).toBe(503);

    setNodeEnv("test");
    process.env.VIEWER_PASSWORD = "test-password";
    expect((await post("/api/ads/downvote", { brand_slug: ad.brand_slug, ad_id: ad.ad_id })).status).toBe(401);
    authState.cookie = sessionToken("test-password");
    expect((await post("/api/ads/downvote", { brand_slug: "../x", ad_id: "1" })).status).toBe(400);
  });

  it("rejects the cron route unless it is the daily caller", async () => {
    const denied = await purge(new Request("http://localhost/api/cron/purge-downvoted"));
    expect(denied.status).toBe(401);

    process.env.CRON_SECRET = "cron-secret";
    const allowed = await purge(
      new Request("http://localhost/api/cron/purge-downvoted", {
        headers: { authorization: "Bearer cron-secret" },
      })
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ ok: true, deleted: 0 });
  });
});
