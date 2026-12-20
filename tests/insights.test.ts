import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readAdsCatalog } from "@/lib/data";
import { applyInsightFilters, emptyInsightQuery } from "@/lib/insightFilters";
import { getInsights, insightFor, insightLookup, searchTextFor } from "@/lib/insights";

const original = process.env.AD_INSIGHTS_PATH;

afterEach(() => {
  if (original == null) delete process.env.AD_INSIGHTS_PATH;
  else process.env.AD_INSIGHTS_PATH = original;
});

describe("insights loader", () => {
  it("loads the catalog file and ignores unknown ids", () => {
    delete process.env.AD_INSIGHTS_PATH;
    expect(getInsights().size).toBe(942);
    const row = insightFor("1173331721045774");
    expect(row?.transcript.startsWith("Gordon Ramsay's 13 piece set")).toBe(true);
    expect(row?.transcript_empty).toBe(false);
    expect(insightFor("not-a-real-ad")).toBeNull();
    expect(searchTextFor("1173331721045774")).toContain("gordon ramsay");
    expect(searchTextFor("not-a-real-ad")).toBe("");
  });

  it("counts the reviewed hook and offer vocabulary on every catalog ad", async () => {
    delete process.env.AD_INSIGHTS_PATH;
    const ads = await readAdsCatalog();
    const lookup = insightLookup();
    const hooks = applyInsightFilters(ads, { ...emptyInsightQuery(), hooks: ["testimonial/UGC"] }, lookup);
    const bogo = applyInsightFilters(ads, { ...emptyInsightQuery(), offers: ["BOGO"] }, lookup);
    expect(hooks.ads).toHaveLength(132);
    expect(bogo.ads).toHaveLength(11);
  });

  it("returns an empty map when the file is missing or unreadable", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "insights-"));
    process.env.AD_INSIGHTS_PATH = path.join(dir, "missing.json");
    expect(getInsights().size).toBe(0);
    expect(insightFor("1173331721045774")).toBeNull();
    expect(searchTextFor("1173331721045774")).toContain("hexclad");

    const broken = path.join(dir, "broken.json");
    writeFileSync(broken, "{not json");
    process.env.AD_INSIGHTS_PATH = broken;
    expect(getInsights().size).toBe(0);
    expect(() => insightFor("1")).not.toThrow();
  });
});
