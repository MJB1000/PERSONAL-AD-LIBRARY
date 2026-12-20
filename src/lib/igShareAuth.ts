import { createHash, timingSafeEqual } from "node:crypto";

const MIN_TOKEN_LENGTH = 24;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 20;

type Bucket = { count: number; start: number };

const failures = new Map<string, Bucket>();

/** Configured share secret, or null when sharing is not set up. */
export function configuredShareToken(): string | null {
  const token = process.env.IG_SHARE_TOKEN?.trim();
  if (!token || token.length < MIN_TOKEN_LENGTH) return null;
  return token;
}

/** Compare SHA-256 digests so the check does not leak the secret through timing. */
export function shareTokensEqual(provided: string, expected: string): boolean {
  const left = createHash("sha256").update(provided).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

export function shareTokenAccepted(provided: string | null, expected: string): boolean {
  return shareTokensEqual(provided ?? "", expected);
}

/**
 * Bearer token, then x-ig-share-token, then a form/JSON `token` field.
 * The value is not logged by the caller.
 */
export function extractShareToken(
  request: Request,
  fields: { token?: string | undefined }
): string | null {
  const authorization = request.headers.get("authorization");
  if (authorization) {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
    if (match) return match[1];
  }
  const header = request.headers.get("x-ig-share-token");
  if (header && header.trim()) return header.trim();
  if (fields.token && fields.token.trim()) return fields.token.trim();
  return null;
}

export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 80);
  }
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 80);
  return "unknown";
}

/** Count a bad token. The 21st failure inside 10 minutes is over the limit. */
export function recordShareFailure(ip: string, now = Date.now()): number {
  if (failures.size > 500) {
    for (const [key, bucket] of failures) {
      if (now - bucket.start >= WINDOW_MS) failures.delete(key);
    }
  }
  const current = failures.get(ip);
  if (!current || now - current.start >= WINDOW_MS) {
    failures.set(ip, { count: 1, start: now });
    return 1;
  }
  current.count += 1;
  return current.count;
}

export function shareFailureLimited(count: number): boolean {
  return count > MAX_FAILURES;
}

export function resetIgShareFailures(): void {
  failures.clear();
}
