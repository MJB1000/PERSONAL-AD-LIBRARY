import { removedKey } from "./removals";

/** Session hint only. The R2 denylist is the source of truth. */
export const REMOVAL_EVENT = "ad-archive-removal";
export const REMOVAL_STORAGE_KEY = "ad-archive-removed-keys";

export type RemovalPhase = "optimistic" | "rollback" | "committed";

export type RemovalEventDetail = {
  brandSlug: string;
  adId: string;
  phase: RemovalPhase;
  message?: string;
};

function dispatch(detail: RemovalEventDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(REMOVAL_EVENT, { detail }));
}

export function readCommittedRemovalKeys(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = sessionStorage.getItem(REMOVAL_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

function writeCommitted(keys: Set<string>) {
  try {
    sessionStorage.setItem(REMOVAL_STORAGE_KEY, JSON.stringify([...keys]));
  } catch {
    /* private mode / quota */
  }
}

export function beginRemoval(brandSlug: string, adId: string) {
  dispatch({ brandSlug, adId, phase: "optimistic" });
}

export function rollbackRemoval(
  brandSlug: string,
  adId: string,
  message?: string
) {
  dispatch({ brandSlug, adId, phase: "rollback", message });
}

export function commitRemoval(
  brandSlug: string,
  adId: string,
  message?: string
) {
  const keys = readCommittedRemovalKeys();
  keys.add(removedKey(brandSlug, adId));
  writeCommitted(keys);
  dispatch({ brandSlug, adId, phase: "committed", message });
}

export function uncommitRemoval(brandSlug: string, adId: string) {
  const keys = readCommittedRemovalKeys();
  keys.delete(removedKey(brandSlug, adId));
  writeCommitted(keys);
  dispatch({ brandSlug, adId, phase: "rollback" });
}

type RequestFailure = { ok: false; error: string; retryable: boolean };

function failureFromStatus(
  status: number,
  redirected: boolean,
  data: { error?: unknown } | null,
  fallback: string
): RequestFailure {
  if (redirected || status === 401) {
    return { ok: false, error: "Sign in again to remove creatives.", retryable: false };
  }
  const error =
    data && typeof data.error === "string" ? data.error : fallback;
  const retryable = status !== 400 && status !== 404 && status !== 401;
  return { ok: false, error, retryable };
}

export async function requestAdDownvote(
  brandSlug: string,
  adId: string,
  downvotedAt: string
): Promise<{ ok: true; downvoted_at: string } | RequestFailure> {
  try {
    const res = await fetch("/api/ads/downvote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
      body: JSON.stringify({
        brand_slug: brandSlug,
        ad_id: adId,
        downvoted_at: downvotedAt,
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: unknown;
      downvoted_at?: unknown;
    } | null;
    if (!res.ok || !data?.ok) {
      return failureFromStatus(res.status, res.redirected, data, "Could not downvote this creative.");
    }
    const downvoted_at =
      typeof data.downvoted_at === "string" ? data.downvoted_at : downvotedAt;
    return { ok: true, downvoted_at };
  } catch {
    return {
      ok: false,
      error: "Could not downvote this creative.",
      retryable: true,
    };
  }
}

export async function requestAdRestore(
  brandSlug: string,
  adId: string
): Promise<{ ok: true } | RequestFailure> {
  try {
    const res = await fetch("/api/ads/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
      body: JSON.stringify({ brand_slug: brandSlug, ad_id: adId }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: unknown;
    } | null;
    if (!res.ok || !data?.ok) {
      return failureFromStatus(res.status, res.redirected, data, "Could not restore this creative.");
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: "Could not restore this creative.",
      retryable: true,
    };
  }
}

export async function requestAdRemoval(
  brandSlug: string,
  adId: string
): Promise<{ ok: true; mediaError: string | null } | RequestFailure> {
  try {
    const res = await fetch("/api/ads/remove", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
      body: JSON.stringify({ brand_slug: brandSlug, ad_id: adId }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: unknown;
      media_error?: unknown;
    } | null;
    if (!res.ok || !data?.ok) {
      const failed = failureFromStatus(
        res.status,
        res.redirected,
        data,
        "Could not remove this creative."
      );
      return failed;
    }
    const mediaError =
      typeof data.media_error === "string" && data.media_error
        ? "Removed, but some media files could not be deleted."
        : null;
    return { ok: true, mediaError };
  } catch {
    return {
      ok: false,
      error: "Could not remove this creative.",
      retryable: true,
    };
  }
}
