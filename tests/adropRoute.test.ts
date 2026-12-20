import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADROP_QUEUE_PATH, parseAdropQueue } from "@/lib/adropQueue";
import { installFakeR2, type FakeR2 } from "./fakeR2";

import { GET, POST } from "@/app/api/ads/adrop/route";

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/ads/adrop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

describe("AD DROP queue route", () => {
  let fake: FakeR2;
  let restore: () => void;

  beforeEach(() => {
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
  });

  it("starts empty, queues, and unqueues", async () => {
    const empty = await GET();
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ items: [], source: "missing" });

    const queued = await post({
      action: "queue",
      brand_slug: "hexclad",
      ad_id: "1173331721045774",
      note: " smoke test ",
    });
    expect(queued.status).toBe(200);
    const body = await queued.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      ad_id: "1173331721045774",
      brand: "hexclad",
      status: "queued",
      note: "smoke test",
    });
    const stored = parseAdropQueue(fake.objects.get(ADROP_QUEUE_PATH)?.body ?? "");
    expect(stored?.[0]?.note).toBe("smoke test");

    const cleared = await post({ action: "unqueue", ad_id: "1173331721045774" });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ items: [] });
  });

  it("retries a 412 and refuses to overwrite a corrupt object", async () => {
    fake.failPuts = 1;
    const queued = await post({
      action: "queue",
      brand_slug: "blundstone",
      ad_id: "1508085521062264",
      note: "retry",
    });
    expect(queued.status).toBe(200);
    expect((await queued.json()).items[0].note).toBe("retry");

    fake.seed(ADROP_QUEUE_PATH, "not-json");
    const refused = await post({
      action: "queue",
      brand_slug: "hexclad",
      ad_id: "1173331721045774",
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ source: "corrupt" });
    expect(fake.objects.get(ADROP_QUEUE_PATH)?.body).toBe("not-json");
  });

  it("rejects an unknown ad and a bad body", async () => {
    const missing = await post({ action: "queue", brand_slug: "hexclad", ad_id: "not-a-real-ad" });
    expect(missing.status).toBe(404);
    const bad = await post({ action: "queue" });
    expect(bad.status).toBe(400);
    const long = await post({
      action: "queue",
      brand_slug: "hexclad",
      ad_id: "1173331721045774",
      note: "x".repeat(501),
    });
    expect(long.status).toBe(400);
    expect(fake.objects.has(ADROP_QUEUE_PATH)).toBe(false);
  });
});
