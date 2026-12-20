import { readFileSync } from "node:fs";

/**
 * Warn when ads.json and ad-insights.json drift apart.
 * Future pulls replace the insights file wholesale, so this is a report, not a gate.
 */
const ads = JSON.parse(readFileSync(new URL("../public/data/ads.json", import.meta.url), "utf8"));
const insights = JSON.parse(
  readFileSync(new URL("../public/data/ad-insights.json", import.meta.url), "utf8")
);
const adIds = new Set(Array.isArray(ads) ? ads.map((ad) => ad?.ad_id).filter(Boolean) : []);
const rows =
  insights && typeof insights === "object" && insights.ads && typeof insights.ads === "object"
    ? insights.ads
    : {};
const insightIds = new Set(Object.keys(rows));
const missing = [...adIds].filter((id) => !insightIds.has(id));
const stale = [...insightIds].filter((id) => !adIds.has(id));

console.log(`ads ${adIds.size}`);
console.log(`insights ${insightIds.size}`);
console.log(`ads without insights: ${missing.length}`);
if (missing.length) console.log(missing.slice(0, 30).join(", "));
console.log(`insights for ids no longer in ads.json: ${stale.length}`);
if (stale.length) console.log(stale.slice(0, 30).join(", "));
process.exit(0);
