import { afterEach, describe, expect, it, vi } from "vitest";
import { viewerJson } from "@/lib/viewerFetch";

describe("viewerJson", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects a request that never responds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: unknown, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          const signal = init?.signal;
          const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
          if (signal?.aborted) {
            abort();
            return;
          }
          signal?.addEventListener("abort", abort, { once: true });
        });
      })
    );
    vi.stubGlobal("window", { location: { assign: vi.fn() } });
    await expect(viewerJson("/api/ads/queue", { timeoutMs: 40 })).rejects.toThrow(/aborted/i);
  });

  it("returns the JSON body when the route answers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ ads: [{ ad_id: "1" }] }), { status: 200 }))
    );
    vi.stubGlobal("window", { location: { assign: vi.fn() } });
    const body = await viewerJson<{ ads: { ad_id: string }[] }>("/api/ads/queue", {
      timeoutMs: 1000,
    });
    expect(body.ads[0]?.ad_id).toBe("1");
  });
});
