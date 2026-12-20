import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET } from "@/app/api/health/route";
import { LIKED_BLOB_PATH, serializeLikedFile } from "@/lib/likes";
import { installFakeR2, type FakeR2 } from "./fakeR2";

describe("GET /api/health", () => {
  let fake: FakeR2;
  let restore: () => void;

  beforeEach(() => {
    process.env.R2_ACCOUNT_ID = "test-account";
    process.env.R2_ACCESS_KEY_ID = "test-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret";
    process.env.R2_BUCKET = "test-bucket";
    process.env.CRON_SECRET = "cron-secret";
    const installed = installFakeR2();
    fake = installed.fake;
    restore = () => installed.spy.mockRestore();
    fake.seed(LIKED_BLOB_PATH, serializeLikedFile([]));
  });

  afterEach(() => {
    restore();
    delete process.env.CRON_SECRET;
  });

  it("returns only booleans without the cron secret", async () => {
    const before = [...fake.objects.keys()];
    const res = await GET(new Request("http://localhost/api/health"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, r2: true, queue: true });
    expect(Object.keys(body).sort()).toEqual(["ok", "queue", "r2"]);
    expect([...fake.objects.keys()]).toEqual(before);
  });

  it("adds timings for the cron secret and finishes inside the budget", async () => {
    const res = await GET(
      new Request("http://localhost/api/health", {
        headers: { authorization: "Bearer cron-secret" },
      })
    );
    const body = (await res.json()) as {
      ok: boolean;
      timings: { r2Ms: number; queueMs: number; totalMs: number };
    };
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.timings.totalMs).toBeLessThan(2000);
    expect(body.timings.queueMs).toBeGreaterThanOrEqual(0);
    expect(body.timings.r2Ms).toBeGreaterThanOrEqual(0);
  });

  it("hides timings when the bearer token is wrong", async () => {
    const res = await GET(
      new Request("http://localhost/api/health", {
        headers: { authorization: "Bearer nope", "user-agent": "vercel-cron/1.0" },
      })
    );
    const body = await res.json();
    expect(body.timings).toBeUndefined();
    expect(body).toEqual({ ok: true, r2: true, queue: true });
  });
});
