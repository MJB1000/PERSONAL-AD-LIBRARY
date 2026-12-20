import { afterEach, describe, expect, it } from "vitest";
import { isCronAuthorized } from "@/lib/cronAuth";

function call(headers: Record<string, string>) {
  return isCronAuthorized(new Request("http://localhost/api/cron/purge-downvoted", { headers }));
}

describe("cron authorization", () => {
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it("requires the bearer token when CRON_SECRET is set", () => {
    process.env.CRON_SECRET = "super-secret";
    expect(call({ authorization: "Bearer super-secret" })).toBe(true);
    expect(call({ authorization: "Bearer wrong" })).toBe(false);
    expect(call({ "user-agent": "vercel-cron/1.0" })).toBe(false);
    expect(call({ "x-vercel-cron": "1" })).toBe(false);
  });

  it("accepts Vercel cron when CRON_SECRET is unset", () => {
    delete process.env.CRON_SECRET;
    expect(call({ "user-agent": "vercel-cron/1.0" })).toBe(true);
    expect(call({ "x-vercel-cron": "1" })).toBe(true);
    expect(call({ "user-agent": "Mozilla/5.0" })).toBe(false);
    expect(call({})).toBe(false);
  });
});
