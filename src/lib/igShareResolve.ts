import { parseIgUrl, type ParsedIgUrl } from "./igUrl";

/**
 * Best-effort resolution of instagram.com/share/... links.
 * Fetches only https://www.instagram.com/share/... (and the bare host).
 * Never throws. A failure leaves the caller on today's share-<token> id.
 */

const TIMEOUT_MS = 3_000;
const MAX_HOPS = 3;
const MAX_BYTES = 300 * 1024;
const USER_AGENT = "facebookexternalhit/1.1";

function isInstagramShareUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  if (host !== "www.instagram.com" && host !== "instagram.com") return false;
  return /^\/share\/(?:(?:p|reel|reels|tv)\/)?[A-Za-z0-9_-]{5,64}\/?$/i.test(url.pathname);
}

function resolveLocation(location: string, base: string): string | null {
  try {
    return new URL(location, base).toString();
  } catch {
    return null;
  }
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  const value = match?.[1] ?? match?.[2];
  return value ? decodeHtml(value) : null;
}

/** Prefer <link rel="canonical">, then og:url. */
export function canonicalFromHtml(html: string): string | null {
  const tags = html.match(/<(?:link|meta)\b[^>]*>/gi) ?? [];
  let og: string | null = null;
  for (const tag of tags) {
    const rel = attr(tag, "rel");
    const property = attr(tag, "property") ?? attr(tag, "name");
    if (rel && rel.toLowerCase() === "canonical") {
      const href = attr(tag, "href");
      if (href) return href;
    }
    if (!og && property && property.toLowerCase() === "og:url") {
      og = attr(tag, "content");
    }
  }
  return og;
}

async function readLimited(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      if (signal.aborted) break;
      const { done, value } = await reader.read();
      if (done || !value) break;
      const room = maxBytes - total;
      const slice = value.byteLength > room ? value.subarray(0, room) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (slice.byteLength < value.byteLength) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* The body may already be closed. */
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

function shortcodeOf(parsed: ParsedIgUrl | null): ParsedIgUrl | null {
  if (!parsed?.shortcode || parsed.kind === "share") return null;
  return parsed;
}

/**
 * Follow up to three share-link hops, or read a canonical/og:url from the body.
 * The whole attempt aborts after 3 seconds. Any failure returns null.
 */
export async function resolveIgShare(input: string): Promise<ParsedIgUrl | null> {
  const start = parseIgUrl(input);
  if (!start || start.kind !== "share" || !isInstagramShareUrl(start.url)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let current = start.url;
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      if (!isInstagramShareUrl(current)) return null;
      const response = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        credentials: "omit",
        cache: "no-store",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml",
        },
      });
      const location = response.headers.get("location");
      if (location && response.status >= 300 && response.status < 400) {
        const next = resolveLocation(location, current);
        if (!next) return null;
        const parsed = parseIgUrl(next);
        const post = shortcodeOf(parsed);
        if (post) return post;
        if (parsed?.kind === "share" && isInstagramShareUrl(parsed.url)) {
          current = parsed.url;
          continue;
        }
        return null;
      }
      const html = await readLimited(response, MAX_BYTES, controller.signal);
      const found = canonicalFromHtml(html);
      if (!found) return null;
      return shortcodeOf(parseIgUrl(found));
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
