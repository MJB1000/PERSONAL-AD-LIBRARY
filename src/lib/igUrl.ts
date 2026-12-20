/**
 * Instagram post URLs shared from the iOS sheet, Android, or a paste.
 * Keep the patterns identical to ig_common.py on the box.
 * Canonical results never keep ?igsh=, ?utm_*, fragments, or any other query.
 */

export type IgKind = "p" | "reel" | "tv" | "share";

export type ParsedIgUrl = {
  id: string;
  shortcode: string | null;
  kind: IgKind;
  url: string;
};

const SHARE_URL =
  /https?:\/\/(?:www\.|m\.)?instagram\.com\/share\/(?:(p|reel|reels|tv)\/)?([A-Za-z0-9_-]{5,64})/i;

const POST_URL =
  /https?:\/\/(?:www\.|m\.)?instagram\.com\/(?:[A-Za-z0-9._]{1,30}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,64})/i;

const LOOSE_URL = /https?:\/\/[^\s<>"']+/gi;

function canonicalKind(raw: string): "p" | "reel" | "tv" {
  const kind = raw.toLowerCase();
  if (kind === "reel" || kind === "reels") return "reel";
  if (kind === "tv") return "tv";
  return "p";
}

function instagramHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "instagram.com" || host === "www.instagram.com" || host === "m.instagram.com";
}

function parseDirect(text: string): ParsedIgUrl | null {
  const share = SHARE_URL.exec(text);
  if (share) {
    const token = share[2];
    const kindToken = share[1] ? canonicalKind(share[1]) : "p";
    return {
      id: `share-${token}`,
      shortcode: null,
      kind: "share",
      url: `https://www.instagram.com/share/${kindToken}/${token}/`,
    };
  }

  const post = POST_URL.exec(text);
  if (post) {
    const kind = canonicalKind(post[1]);
    const shortcode = post[2];
    return {
      id: shortcode,
      shortcode,
      kind,
      url: `https://www.instagram.com/${kind}/${shortcode}/`,
    };
  }

  return null;
}

function decodeNext(value: string): string {
  let current = value.trim();
  for (let i = 0; i < 2; i += 1) {
    if (!current.includes("%")) break;
    try {
      const decoded = decodeURIComponent(current);
      if (decoded === current) break;
      current = decoded;
    } catch {
      break;
    }
  }
  return current;
}

function asInstagramUrl(value: string): string {
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("//")) return `https:${value}`;
  if (value.startsWith("/")) return `https://www.instagram.com${value}`;
  return `https://www.instagram.com/${value}`;
}

/** Login wall URLs hide the post in ?next=. Take the shortcode from that parameter. */
function parseLoginNext(text: string): ParsedIgUrl | null {
  const matches = text.match(LOOSE_URL);
  if (!matches) return null;
  for (const raw of matches) {
    const trimmed = raw.replace(/[),.;]+$/, "");
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      continue;
    }
    if (!instagramHost(url.hostname)) continue;
    const next = url.searchParams.get("next");
    if (!next) continue;
    const parsed = parseDirect(asInstagramUrl(decodeNext(next)));
    if (parsed) return parsed;
  }
  return null;
}

/** First Instagram post or reel URL in free text. Profiles and stories are ignored. */
export function parseIgUrl(text: string): ParsedIgUrl | null {
  if (typeof text !== "string" || !text) return null;
  return parseDirect(text) ?? parseLoginNext(text);
}

/** Caption embed. Unresolved share links have no shortcode yet, so they return null. */
export function embedUrl(item: {
  kind: string;
  shortcode: string | null;
}): string | null {
  if (!item.shortcode) return null;
  if (item.kind !== "p" && item.kind !== "reel" && item.kind !== "tv") return null;
  return `https://www.instagram.com/${item.kind}/${item.shortcode}/embed/captioned/`;
}
