import type { Ad } from "./types";

/**
 * Poster, video, and download URLs stay on the same origin (`/media/...`)
 * so the viewer session cookie is sent. `next.config.ts` rewrites those
 * requests to `/api/media/...`, which streams the private R2 object.
 * Object key = path relative to `public/media` (the part after `/media/`).
 */
export function posterSrc(posterPath: string): string {
  // ads.json stores paths like "media/brand/id/poster.jpg"
  return posterPath.startsWith("/") ? posterPath : `/${posterPath}`;
}

/** Local video beside poster: media/{brand}/{adId}/video.mp4 */
export function videoSrc(brandSlug: string, adId: string): string {
  return `/media/${brandSlug}/${adId}/video.mp4`;
}

/** Normalize ads.json video paths to absolute public URLs (empty if none copied). */
export function localVideoPaths(ad: Ad): string[] {
  if (ad.videos && ad.videos.length > 0) {
    return ad.videos.map((p) => (p.startsWith("/") ? p : `/${p}`));
  }
  return [];
}

export function formatDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("en-AU", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "Australia/Melbourne",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export function truncate(text: string, max = 120): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= max) return cleaned;
  return cleaned.slice(0, max - 1).trimEnd() + "…";
}
