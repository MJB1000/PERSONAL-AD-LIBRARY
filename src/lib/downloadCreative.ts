import type { Ad } from "./types";
import { localVideoPaths, posterSrc } from "./media";

export type CreativeMedia = {
  kind: "video" | "image";
  url: string;
  filename: string;
};

export function bestCreativeMedia(ad: Ad): CreativeMedia | null {
  const videos = localVideoPaths(ad);
  if (videos.length > 0) {
    const url = videos[0];
    const ext = url.toLowerCase().endsWith(".webm") ? "webm" : "mp4";
    return { kind: "video", url, filename: `video.${ext}` };
  }
  if (ad.posters?.[0]) {
    const url = posterSrc(ad.posters[0]);
    const lower = url.toLowerCase();
    const ext = lower.endsWith(".png")
      ? "png"
      : lower.endsWith(".webp")
        ? "webp"
        : "jpg";
    return { kind: "image", url, filename: `image.${ext}` };
  }
  return null;
}

export function downloadButtonLabel(ad: Ad): string | null {
  const media = bestCreativeMedia(ad);
  if (!media) return null;
  return media.kind === "video" ? "Download video" : "Download image";
}

export function buildCopyTxt(ad: Ad): string {
  const lines: string[] = [
    `Headline: ${ad.headline?.trim() || "(none)"}`,
    "",
    "Body:",
    ad.body?.trim() || "(none)",
    "",
    `Description: ${ad.description?.trim() || "(none)"}`,
    "",
    "---",
    `Brand: ${ad.page_name}`,
    `Brand slug: ${ad.brand_slug}`,
    `CTA: ${ad.cta || "(none)"}${ad.cta_type ? ` (${ad.cta_type})` : ""}`,
    `Display format: ${ad.display_format || "(none)"}`,
    `Start date: ${ad.start_date || "(none)"}`,
    `End date: ${ad.end_date || "(none)"}`,
    `Active: ${ad.is_active ? "yes" : "no"}`,
    `Ad ID: ${ad.ad_id}`,
    `Meta Ads Library: ${ad.ads_library_link}`,
    ad.caption ? `Caption: ${ad.caption}` : null,
    ad.link_url ? `Link URL: ${ad.link_url}` : null,
    "",
    "Viewer note: Creative + copy packaged from the private Ad Archive viewer. Copy fields come from Meta Ads Library snapshots; empty fields were not invented.",
  ].filter((l): l is string => l != null);

  return lines.join("\n") + "\n";
}

async function fetchAsArrayBuffer(url: string): Promise<ArrayBuffer> {
  // Same-origin `/media/...` so the httpOnly viewer cookie is included.
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  return res.arrayBuffer();
}

function triggerDownload(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
}

/** Client-side ZIP: creative media + copy.txt */
export async function downloadCreativeZip(ad: Ad): Promise<void> {
  const media = bestCreativeMedia(ad);
  if (!media) throw new Error("No local media");

  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();

  const buf = await fetchAsArrayBuffer(media.url);
  zip.file(media.filename, buf);
  zip.file("copy.txt", buildCopyTxt(ad));

  const blob = await zip.generateAsync({ type: "blob" });
  const zipName = `${ad.brand_slug}-${ad.ad_id}.zip`;
  triggerDownload(blob, zipName);
}

/**
 * Several creatives in one zip. Each ad gets a folder with the media file
 * and copy.txt. Ads with no media are skipped.
 */
export async function downloadCreativesZip(
  ads: Ad[],
  filename = "swipe-file.zip"
): Promise<void> {
  if (ads.length === 1) {
    await downloadCreativeZip(ads[0]);
    return;
  }
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  let packed = 0;
  for (const ad of ads) {
    const media = bestCreativeMedia(ad);
    if (!media) continue;
    const folder = zip.folder(`${ad.brand_slug}-${ad.ad_id}`);
    if (!folder) continue;
    const buf = await fetchAsArrayBuffer(media.url);
    folder.file(media.filename, buf);
    folder.file("copy.txt", buildCopyTxt(ad));
    packed += 1;
  }
  if (packed === 0) throw new Error("No local media");
  const blob = await zip.generateAsync({ type: "blob" });
  triggerDownload(blob, filename);
}
