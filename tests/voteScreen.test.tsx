/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { VoteScreen } from "@/components/viewer/VoteScreen";
import { resetLikeClientForTests } from "@/lib/likeClient";
import { emptyInsightQuery } from "@/lib/insightFilters";
import { resetRemovalQueueForTests } from "@/lib/removalQueue";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const memo = {
  lane: "creative-swipe",
  brand_slug: "memobottle",
  page_name: "memobottle",
  page_id: "1",
  ad_id: "1056972010701865",
  headline: "Something unexpected is coming.",
  body: "Something's going on at memobottle HQ.",
  description: null,
  caption: null,
  cta: null,
  cta_type: null,
  is_active: true,
  start_date: "2026-10-10T07:00:00.000Z",
  end_date: null,
  ads_library_link: "https://example.com",
  link_url: null,
  display_format: "VIDEO",
  posters: ["media/memobottle/1056972010701865/poster.jpg"],
  has_video: true,
  videos: [],
};

describe("VoteScreen loads unvoted ads", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    resetLikeClientForTests();
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/ads/liked")) {
          return json({ liked: [], source: "primary" });
        }
        if (url.includes("/api/ads/queue")) {
          return json({ ads: [memo], total: 60, nextCursor: null });
        }
        return json({});
      })
    );
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
    vi.unstubAllGlobals();
    resetLikeClientForTests();
    resetRemovalQueueForTests();
  });

  it("fetches the queue when likes become ready, even if that does not re-render", async () => {
    await act(async () => {
      root.render(createElement(VoteScreen, { brand: null, onBrand: () => {} }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const fetchMock = vi.mocked(fetch);
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("/api/ads/queue"))).toBe(true);
    expect(host.textContent).toContain("memobottle");
    expect(host.textContent).toContain("60 new left");
    expect(host.textContent).not.toContain("All caught up");
    expect(host.textContent).not.toContain("Running");
    expect(urls.some((url) => url.includes("order=longest"))).toBe(false);
  });

  it("can switch the queue to longest running without changing the first load", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ads/liked")) return json({ liked: [], source: "primary" });
      if (url.includes("/api/ads/brands")) return json({ brands: [] });
      if (url.includes("/api/ads/queue")) {
        return json({
          ads: [{ ...memo, running_days: 48 }],
          total: 12,
          nextCursor: null,
        });
      }
      return json({});
    });

    await act(async () => {
      root.render(createElement(VoteScreen, { brand: null, onBrand: () => {} }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(host.textContent).not.toContain("Running 48 days");

    const open = [...host.querySelectorAll("button")].find((button) => button.textContent === "All brands");
    await act(async () => {
      open?.click();
    });
    const longest = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Longest running"
    );
    await act(async () => {
      longest?.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const urls = vi.mocked(fetch).mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes("/api/ads/queue") && url.includes("order=longest"))).toBe(
      true
    );
    expect(host.textContent).toContain("Running 48 days");
  });

  it("preloads the next two cards in the queue", async () => {
    const ads = [0, 1, 2].map((n) => ({
      ...memo,
      ad_id: `card-${n}`,
      posters: [`media/memobottle/card-${n}/poster.jpg`],
    }));
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ads/liked")) return json({ liked: [], source: "primary" });
      if (url.includes("/api/ads/queue")) return json({ ads, total: 77, nextCursor: "more" });
      return json({});
    });

    await act(async () => {
      root.render(createElement(VoteScreen, { brand: null, onBrand: () => {} }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const hrefs = [...document.head.querySelectorAll('link[rel="preload"]')].map((node) =>
      node.getAttribute("href")
    );
    expect(hrefs).toEqual([
      "/media/memobottle/card-1/poster.jpg",
      "/media/memobottle/card-2/poster.jpg",
    ]);
    expect(host.textContent).toContain("77 new left");
  });

  it("shows Retry instead of the skeleton when the queue fails", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ads/liked")) return json({ liked: [], source: "primary" });
      if (url.includes("/api/ads/queue")) return json({ error: "Timed out" }, 503);
      return json({});
    });

    await act(async () => {
      root.render(createElement(VoteScreen, { brand: null, onBrand: () => {} }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(host.textContent).toContain("Couldn't load new ads.");
    expect(host.textContent).toContain("Retry");
    expect(host.querySelector(".skeleton")).toBeNull();
  });

  it("collapses hook, angle, offer and dates behind Filters, and still applies them", async () => {
    await act(async () => {
      root.render(
        createElement(VoteScreen, {
          brand: null,
          onBrand: () => {},
          filters: { ...emptyInsightQuery(), hooks: ["demo"] },
        })
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const panel = host.querySelector("#vote-filters");
    expect(panel?.classList.contains("hidden")).toBe(true);
    expect(panel?.querySelector('[aria-label="From"]')).toBeTruthy();
    expect(panel?.querySelector('[aria-label="To"]')).toBeTruthy();
    expect(panel?.querySelector('[aria-label="Format"]')).toBeTruthy();
    expect(panel?.querySelector('[aria-label="Brand"]')).toBeNull();
    expect(host.querySelector('[aria-label="Brand"]')).toBeTruthy();
    const seven = [...host.querySelectorAll("button")].find((button) => button.textContent === "7d");
    expect(seven).toBeTruthy();
    expect(panel?.contains(seven!)).toBe(false);

    const toggle = host.querySelector<HTMLButtonElement>("[aria-controls='vote-filters']");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle?.textContent).toContain("Filters");
    expect(toggle?.textContent).toContain("(1)");
    const visibleDemo = [...host.querySelectorAll("button")].filter(
      (button) => !panel?.contains(button) && (button.textContent || "").includes("demo")
    );
    expect(visibleDemo.length).toBeGreaterThan(0);

    const queued = vi.mocked(fetch).mock.calls.map((call) => String(call[0]));
    expect(queued.some((url) => url.includes("/api/ads/queue") && url.includes("hook=demo"))).toBe(true);

    const stage = host.querySelector("[data-vote-media='true']");
    expect(stage?.getAttribute("style")).toContain("min(55vh, 520px)");
    expect(host.querySelector(".line-clamp-3")).toBeTruthy();
    const upvote = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Upvote"));
    expect(upvote?.className).toContain("h-11");
    expect(upvote?.className).not.toContain("min-h-16");

    await act(async () => {
      toggle?.click();
    });
    expect(localStorage.getItem("ad-archive-vote-filters-open")).toBe("1");
    expect(host.querySelector("#vote-filters")?.classList.contains("hidden")).toBe(false);
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
  });

  it("restores an open Filters panel from localStorage", async () => {
    localStorage.setItem("ad-archive-vote-filters-open", "1");
    await act(async () => {
      root.render(createElement(VoteScreen, { brand: null, onBrand: () => {} }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(host.querySelector("[aria-controls='vote-filters']")?.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector("#vote-filters")?.classList.contains("hidden")).toBe(false);
  });

  it("keeps arrow, upvote, downvote and undo shortcuts working", async () => {
    const ads = [0, 1].map((n) => ({
      ...memo,
      ad_id: `card-${n}`,
      headline: n === 0 ? "First headline" : "Second headline",
      body: n === 0 ? "First body copy" : "Second body copy",
    }));
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ads/liked")) return json({ liked: [], source: "primary" });
      if (url.includes("/api/ads/queue")) return json({ ads, total: 2, nextCursor: null });
      if (url.includes("/api/ads/remove") || url.includes("/api/ads/downvote")) return json({ ok: true });
      return json({ ok: true });
    });

    await act(async () => {
      root.render(createElement(VoteScreen, { brand: null, onBrand: () => {} }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(host.textContent).toContain("First headline");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    });
    expect(host.textContent).toContain("Second headline");
    expect(host.textContent).not.toContain("First headline");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    });
    expect(host.textContent).toContain("First headline");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "u" }));
    });
    expect(host.textContent).toContain("Saved to swipe file");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z" }));
    });
    expect(host.textContent).not.toContain("Saved to swipe file");
    expect(host.textContent).toContain("First headline");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "d" }));
    });
    expect(host.textContent).toContain("1 new left");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "m" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    });
    expect(host.textContent).toContain("2 new left");
    expect(host.textContent).toContain("First headline");
  });
});
