import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const R2_ROUTES = [
  "src/app/api/media/[...path]/route.ts",
  "src/app/api/ads/batch/route.ts",
  "src/app/api/ads/brands/route.ts",
  "src/app/api/ads/browse/route.ts",
  "src/app/api/ads/downvote/route.ts",
  "src/app/api/ads/downvoted/route.ts",
  "src/app/api/ads/liked/route.ts",
  "src/app/api/ads/one/route.ts",
  "src/app/api/ads/adrop/route.ts",
  "src/app/api/ads/queue/route.ts",
  "src/app/api/ads/transcript/route.ts",
  "src/app/api/ig/saves/route.ts",
  "src/app/api/ig/transcript/route.ts",
  "src/app/api/ig/queue/route.ts",
  "src/app/api/ig-share/route.ts",
  "src/app/api/ads/remove/route.ts",
  "src/app/api/ads/restore/route.ts",
  "src/app/api/cron/purge-downvoted/route.ts",
  "src/app/api/health/route.ts",
];

describe("R2 routes run in Sydney", () => {
  it("sets syd1 on the project and on every route that reads R2", () => {
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { regions?: string[] };
    expect(vercel.regions).toEqual(["syd1"]);
    for (const file of R2_ROUTES) {
      expect(readFileSync(file, "utf8"), file).toContain('export const preferredRegion = "syd1"');
    }
  });
});
