/** A hung Vote request used to leave the skeleton up until the tab was closed. */
export const VIEWER_FETCH_TIMEOUT_MS = 8000;

type ViewerInit = RequestInit & { timeoutMs?: number };

export async function viewerJson<T>(url: string, init?: ViewerInit): Promise<T> {
  const timeoutMs = init?.timeoutMs ?? VIEWER_FETCH_TIMEOUT_MS;
  const { timeoutMs: _timeoutMs, ...rest } = init ?? {};
  void _timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const parent = rest.signal;
  const onParentAbort = () => controller.abort();
  parent?.addEventListener("abort", onParentAbort);
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      signal: controller.signal,
      credentials: "same-origin",
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", onParentAbort);
  }
  if (res.status === 401) {
    window.location.assign("/login?from=/");
    throw new Error("Unauthorized");
  }
  if (!res.ok) {
    throw new Error(`Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}
