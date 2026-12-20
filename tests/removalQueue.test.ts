/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REMOVAL_STORAGE_KEY, readCommittedRemovalKeys } from "@/lib/removalClient";
import { removedKey } from "@/lib/removals";
import {
  CURATION_EVENT,
  getCurationSnapshot,
  initRemovalQueue,
  resetRemovalQueueForTests,
  scheduleRemoval,
  undoLatest,
  UNDO_MS,
  type CurationSnapshot,
} from "@/lib/removalQueue";

const PENDING_KEY = "ad-archive-pending-removals";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function callBody(index = 0): {
  brand_slug: string;
  ad_id: string;
  downvoted_at?: string;
} {
  const fetchMock = vi.mocked(fetch);
  const init = fetchMock.mock.calls[index]?.[1];
  return JSON.parse(String(init?.body));
}

describe("downvote undo queue", () => {
  let sendBeacon: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    resetRemovalQueueForTests();
    sessionStorage.clear();
    sendBeacon = vi.fn(() => true);
    vi.stubGlobal("navigator", { sendBeacon });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ ok: true, media_error: null }))
    );
  });

  afterEach(() => {
    resetRemovalQueueForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits out the undo window before calling the remove API", async () => {
    scheduleRemoval("nobiggie", "111");
    expect(fetch).not.toHaveBeenCalled();
    expect(getCurationSnapshot().pending?.adId).toBe("111");

    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(fetch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(callBody()).toMatchObject({ brand_slug: "nobiggie", ad_id: "111" });
    expect(callBody().downvoted_at).toEqual(expect.any(String));
    expect(fetch).toHaveBeenCalledWith(
      "/api/ads/downvote",
      expect.objectContaining({ keepalive: true, method: "POST" })
    );
    expect(readCommittedRemovalKeys().has(removedKey("nobiggie", "111"))).toBe(true);
    expect(getCurationSnapshot().deletedCount).toBe(1);
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it("undo cancels the removal and never calls the API", async () => {
    scheduleRemoval("nobiggie", "111");
    expect(undoLatest()).toBe(true);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(fetch).not.toHaveBeenCalled();
    expect(readCommittedRemovalKeys().size).toBe(0);
    expect(getCurationSnapshot().deletedCount).toBe(0);
    expect(getCurationSnapshot().pending).toBeNull();
  });

  it("commits the previous ad when the next one is downvoted", async () => {
    scheduleRemoval("nobiggie", "111");
    scheduleRemoval("becks-broth", "222");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(callBody(0)).toMatchObject({ brand_slug: "nobiggie", ad_id: "111" });
    expect(getCurationSnapshot().pending?.adId).toBe("222");

    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(callBody(1)).toMatchObject({ brand_slug: "becks-broth", ad_id: "222" });
    expect(getCurationSnapshot().deletedCount).toBe(2);
  });

  it("rolls the ad back when the server rejects it", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ error: "Ad not found" }, 404)
    );
    const phases: string[] = [];
    window.addEventListener("ad-archive-removal", (event) => {
      phases.push((event as CustomEvent<{ phase: string }>).detail.phase);
    });

    scheduleRemoval("nobiggie", "111");
    await vi.advanceTimersByTimeAsync(UNDO_MS);

    expect(phases).toEqual(["optimistic", "rollback"]);
    expect(getCurationSnapshot().error).toContain("Ad not found");
    expect(readCommittedRemovalKeys().size).toBe(0);
    expect(getCurationSnapshot().deletedCount).toBe(0);
  });

  it("keeps a failed downvote and retries until the server accepts it", async () => {
    let calls = 0;
    vi.mocked(fetch).mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return jsonResponse({ ok: true, downvoted_at: "2026-10-08T00:00:00.000Z" });
    });

    scheduleRemoval("nobiggie", "111");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(calls).toBe(1);
    expect(readCommittedRemovalKeys().size).toBe(0);
    expect(getCurationSnapshot().notice).toContain("Saved on this phone");

    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    expect(readCommittedRemovalKeys().has(removedKey("nobiggie", "111"))).toBe(true);
    expect(getCurationSnapshot().deletedCount).toBe(1);
  });

  it("flushes on visibilitychange with the normal remove request", async () => {
    scheduleRemoval("nobiggie", "111");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(undoLatest()).toBe(false);
  });

  it("seals pending removals with sendBeacon on pagehide", () => {
    scheduleRemoval("nobiggie", "111");
    window.dispatchEvent(new Event("pagehide"));
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(sendBeacon.mock.calls[0]?.[0]).toBe("/api/ads/downvote");
    expect(fetch).not.toHaveBeenCalled();
    expect(readCommittedRemovalKeys().has(removedKey("nobiggie", "111"))).toBe(true);
    expect(getCurationSnapshot().deletedCount).toBe(1);
    expect(sessionStorage.getItem(PENDING_KEY)).toBeNull();
    const stored = sessionStorage.getItem(REMOVAL_STORAGE_KEY);
    expect(stored).toContain("nobiggie:111");
  });

  it("falls back to a keepalive fetch when sendBeacon refuses", () => {
    sendBeacon.mockReturnValue(false);
    scheduleRemoval("nobiggie", "111");
    window.dispatchEvent(new Event("pagehide"));
    expect(fetch).toHaveBeenCalledWith(
      "/api/ads/downvote",
      expect.objectContaining({ keepalive: true })
    );
  });

  it("commits a pending removal that survived a crash", async () => {
    sessionStorage.setItem(
      PENDING_KEY,
      JSON.stringify([{ brandSlug: "fxd", adId: "333" }])
    );
    initRemovalQueue();
    await Promise.resolve();
    expect(callBody()).toMatchObject({ brand_slug: "fxd", ad_id: "333" });
  });

  it("can downvote again after the page is hidden and shown", async () => {
    scheduleRemoval("nobiggie", "111");
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pageshow"));
    scheduleRemoval("becks-broth", "222");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(callBody(1)).toMatchObject({ brand_slug: "becks-broth", ad_id: "222" });
    expect(getCurationSnapshot().deletedCount).toBe(2);
  });

  it("retries a failed downvote that was stuck after the page was hidden", async () => {
    let calls = 0;
    vi.mocked(fetch).mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return jsonResponse({ ok: true, downvoted_at: "2026-10-08T00:00:00.000Z" });
    });

    scheduleRemoval("kincrome", "1446196450909710");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(getCurationSnapshot().notice).toContain("Saved on this phone");
    expect(localStorage.getItem("ad-archive-vote-outbox")).toContain("1446196450909710");

    window.dispatchEvent(new Event("pagehide"));
    expect(readCommittedRemovalKeys().size).toBe(0);
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);

    expect(calls).toBe(2);
    expect(readCommittedRemovalKeys().has(removedKey("kincrome", "1446196450909710"))).toBe(true);
    expect(localStorage.getItem("ad-archive-vote-outbox")).toBeNull();
  });

  it("publishes a snapshot the toaster can render", () => {
    const seen: CurationSnapshot[] = [];
    window.addEventListener(CURATION_EVENT, (event) => {
      seen.push((event as CustomEvent<CurationSnapshot>).detail);
    });
    scheduleRemoval("nobiggie", "111");
    expect(seen.at(-1)?.pending?.adId).toBe("111");
  });
});
