/**
 * Group same-brand creatives that share a poster or a video file and write
 * public/data/variant-groups.json.
 *
 *   node --experimental-strip-types scripts/group-variants.ts \
 *     --base http://127.0.0.1:3000 \
 *     --password "$VIEWER_PASSWORD"
 *
 * Posters are fetched from the viewer's /api/media route. The script
 * never deletes media. It prints a dry-run of the bytes a later cleanup
 * could drop by removing non-representative variant files.
 */
import { createHash } from "crypto";
import { readFileSync, writeFileSync } from "fs";
import path from "path";
import { createRequire } from "module";
import { decode as decodeJpeg } from "jpeg-js";
import {
  VARIANT_GROUP_METHOD,
  dHashFromRgba,
  groupCreatives,
  parseVariantGroups,
  parseMp4DurationMs,
  uniteVariantGroups,
  type CreativeFact,
  type GroupableAd,
  type VariantGroup,
  type VariantGroupsFile,
} from "../src/lib/variantGroups.ts";

const require = createRequire(import.meta.url);
const { PNG } = require("pngjs") as {
  PNG: {
    sync: {
      read: (buffer: Buffer) => { width: number; height: number; data: Buffer };
    };
  };
};

type CatalogAd = GroupableAd & {
  has_video?: boolean;
  posters?: string[];
  videos?: string[];
};

const root = process.cwd();
const catalogPath = path.join(root, "public", "data", "ads.json");
const outPath = path.join(root, "public", "data", "variant-groups.json");

function arg(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index < 0) return null;
  return process.argv[index + 1] ?? null;
}

const base = (arg("--base") ?? process.env.VIEWER_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const password = arg("--password") ?? process.env.VIEWER_PASSWORD ?? "";
const previousPath = arg("--previous") ?? outPath;

function readPreviousGroups(file: string): VariantGroup[] {
  try {
    return parseVariantGroups(readFileSync(file, "utf8")) ?? [];
  } catch {
    return [];
  }
}

async function pool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      if (item !== undefined) await worker(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
}

function decodePoster(bytes: Buffer): { width: number; height: number; data: Uint8Array } | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    try {
      const png = PNG.sync.read(bytes);
      return { width: png.width, height: png.height, data: png.data };
    } catch {
      return null;
    }
  }
  try {
    const jpeg = decodeJpeg(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      maxMemoryUsageInMB: 128,
    });
    return { width: jpeg.width, height: jpeg.height, data: jpeg.data };
  } catch {
    return null;
  }
}

async function login(): Promise<string> {
  if (!password) throw new Error("Pass --password or set VIEWER_PASSWORD.");
  const response = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!response.ok) throw new Error(`Login failed (${response.status})`);
  const cookies = response.headers.getSetCookie?.() ?? [];
  const fromList = cookies.map((row) => row.split(";")[0]).find((row) => row?.startsWith("viewer_session="));
  if (fromList) return fromList;
  const raw = response.headers.get("set-cookie") ?? "";
  const match = raw.match(/viewer_session=[^;]+/);
  if (!match) throw new Error("Login did not set a viewer session.");
  return match[0];
}

async function fetchBytes(
  cookie: string,
  url: string,
  range?: string
): Promise<{ status: number; bytes: Buffer; headers: Headers }> {
  const response = await fetch(url, {
    headers: {
      cookie,
      ...(range ? { range } : {}),
    },
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, bytes, headers: response.headers };
}

function contentTotal(headers: Headers, fallback: number): number | null {
  const length = Number(headers.get("content-length"));
  if (Number.isFinite(length) && length > 0 && !headers.get("content-range")) return length;
  const range = headers.get("content-range") ?? "";
  const match = range.match(/\/(\d+)\s*$/);
  if (match) return Number(match[1]);
  return fallback > 0 ? fallback : null;
}

async function main() {
  const previous = readPreviousGroups(previousPath);
  console.log(`keeping ${previous.length} previously published groups from ${previousPath}`);
  const ads = JSON.parse(readFileSync(catalogPath, "utf8")) as CatalogAd[];
  const byKey = new Map(ads.map((ad) => [`${ad.brand_slug}:${ad.ad_id}`, ad]));
  console.log(`catalog ${ads.length} ads, hashing every poster`);
  const cookie = await login();
  const facts = new Map<string, CreativeFact>();
  const posterBytes = new Map<string, number>();
  let fetched = 0;
  let hashed = 0;

  await pool(ads, 6, async (ad) => {
    const key = `${ad.brand_slug}:${ad.ad_id}`;
    const url = `${base}/api/media/${ad.brand_slug}/${ad.ad_id}/poster.jpg`;
    try {
      const result = await fetchBytes(cookie, url);
      fetched += 1;
      if (result.status !== 200 || result.bytes.length < 32) {
        facts.set(key, { hash: null, width: null, height: null, durationMs: null });
        return;
      }
      posterBytes.set(key, result.bytes.length);
      const image = decodePoster(result.bytes);
      const hash = image ? dHashFromRgba(image.data, image.width, image.height) : null;
      if (hash) hashed += 1;
      facts.set(key, {
        hash,
        width: image?.width ?? null,
        height: image?.height ?? null,
        durationMs: null,
      });
    } catch (err) {
      facts.set(key, { hash: null, width: null, height: null, durationMs: null });
      console.error("poster failed", key, err instanceof Error ? err.message : err);
    }
  });
  console.log(`posters fetched ${fetched}, hashed ${hashed}`);

  const videoAds = ads.filter((ad) => ad.has_video);
  console.log(`fingerprinting ${videoAds.length} videos`);
  await pool(videoAds, 6, async (ad) => {
    const key = `${ad.brand_slug}:${ad.ad_id}`;
    const fact = facts.get(key) ?? {
      hash: null,
      width: null,
      height: null,
      durationMs: null,
    };
    facts.set(key, fact);
    const url = `${base}/api/media/${ad.brand_slug}/${ad.ad_id}/video.mp4`;
    try {
      const head = await fetchBytes(cookie, url, "bytes=0-65535");
      let duration = parseMp4DurationMs(head.bytes);
      const total = contentTotal(head.headers, head.status === 200 ? head.bytes.length : 0);
      if (duration == null && total && total > head.bytes.length) {
        const tail = await fetchBytes(cookie, url, `bytes=${Math.max(0, total - 65536)}-${total - 1}`);
        duration = parseMp4DurationMs(tail.bytes);
      }
      fact.durationMs = duration;
      if (total && total >= 32 && head.bytes.length >= 32) {
        const sample = createHash("sha256").update(head.bytes.subarray(0, 65536)).digest("hex");
        fact.videoKey = `${total}:${duration ?? "na"}:${sample}`;
      } else {
        fact.videoKey = null;
      }
    } catch {
      fact.durationMs = null;
      fact.videoKey = null;
    }
  });

  const fresh = groupCreatives(ads, facts);
  const groups = uniteVariantGroups(fresh, previous, ads, facts);
  console.log(`fresh groups ${fresh.length}, after keeping published groups ${groups.length}`);
  const file: VariantGroupsFile = {
    version: 1,
    generated_at: new Date().toISOString(),
    method: VARIANT_GROUP_METHOD,
    groups,
  };
  writeFileSync(outPath, `${JSON.stringify(file, null, 2)}\n`);

  const nonReps: CatalogAd[] = [];
  for (const group of groups) {
    for (const member of group.members) {
      if (member.ad_id === group.representative_id) continue;
      const ad = byKey.get(`${group.brand_slug}:${member.ad_id}`);
      if (ad) nonReps.push(ad);
    }
  }

  let videoBytes = 0;
  let videoFiles = 0;
  let posterFiles = 0;
  let posterTotal = 0;
  await pool(nonReps, 4, async (ad) => {
    const key = `${ad.brand_slug}:${ad.ad_id}`;
    const poster = posterBytes.get(key) ?? 0;
    if (poster > 0) {
      posterFiles += 1;
      posterTotal += poster;
    }
    if (!ad.has_video) return;
    const url = `${base}/api/media/${ad.brand_slug}/${ad.ad_id}/video.mp4`;
    try {
      const response = await fetch(url, { method: "HEAD", headers: { cookie } });
      let length = Number(response.headers.get("content-length"));
      if (!response.ok || !Number.isFinite(length) || length <= 0) {
        const probe = await fetchBytes(cookie, url, "bytes=0-0");
        length = contentTotal(probe.headers, 0) ?? 0;
      }
      if (length > 0) {
        videoFiles += 1;
        videoBytes += length;
      }
    } catch {
      /* missing video is not part of the estimate */
    }
  });

  const collapsed = ads.length - nonReps.length;
  const byBrand = new Map<string, { before: number; saved: number }>();
  for (const ad of ads) {
    const row = byBrand.get(ad.brand_slug) ?? { before: 0, saved: 0 };
    row.before += 1;
    byBrand.set(ad.brand_slug, row);
  }
  for (const ad of nonReps) {
    const row = byBrand.get(ad.brand_slug);
    if (row) row.saved += 1;
  }
  const top = [...byBrand.entries()]
    .map(([brand, row]) => ({
      brand,
      before: row.before,
      after: row.before - row.saved,
      saved: row.saved,
    }))
    .sort((a, b) => b.saved - a.saved || a.brand.localeCompare(b.brand))
    .slice(0, 5);

  const examples = groups
    .slice()
    .sort((a, b) => b.members.length - a.members.length)
    .slice(0, 6)
    .map((group) => ({
      id: group.id,
      representative_id: group.representative_id,
      count: group.members.length,
      labels: group.members.map((member) => member.label),
    }));

  const summary = {
    ads: ads.length,
    groups: groups.length,
    collapsed,
    top,
    examples,
    cleanup: {
      non_representative_ads: nonReps.length,
      poster_files: posterFiles,
      video_files: videoFiles,
      poster_bytes: posterTotal,
      video_bytes: videoBytes,
      total_bytes: posterTotal + videoBytes,
      total_mb: Math.round(((posterTotal + videoBytes) / (1024 * 1024)) * 10) / 10,
    },
  };
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
