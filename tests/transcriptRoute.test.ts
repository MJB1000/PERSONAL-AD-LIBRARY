import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFakeR2, type FakeR2 } from "./fakeR2";
import { GET } from "@/app/api/ads/transcript/route";

function get(ad: string) {
  return GET(new Request(`http://localhost/api/ads/transcript?ad=${encodeURIComponent(ad)}`));
}

describe("transcript route", () => {
  let restore: () => void;

  beforeEach(() => {
    delete process.env.VIEWER_PASSWORD;
    delete process.env.AD_INSIGHTS_PATH;
    process.env.R2_ACCOUNT_ID = "test-account";
    process.env.R2_ACCESS_KEY_ID = "test-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret";
    process.env.R2_BUCKET = "test-bucket";
    const installed = installFakeR2();
    restore = () => installed.spy.mockRestore();
    void (installed.fake satisfies FakeR2);
  });

  afterEach(() => {
    restore();
  });

  it("returns a transcript and 404 when there is none", async () => {
    const ok = await get("1173331721045774");
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.ad_id).toBe("1173331721045774");
    expect(body.transcript.startsWith("Gordon Ramsay's 13 piece set is on sale for Black Friday")).toBe(true);
    expect(ok.headers.get("cache-control")).toBe("no-store");

    const silent = await get("1508085521062264");
    expect(silent.status).toBe(404);

    const missing = await get("not-a-real-ad");
    expect(missing.status).toBe(404);

    const bad = await get("../etc");
    expect(bad.status).toBe(400);
  });
});
