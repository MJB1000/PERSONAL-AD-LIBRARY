/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type MutableRefObject, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MEDIA_AUTO_RETRIES, MEDIA_STALL_MS, useMediaRetry } from "@/hooks/useMediaRetry";
import { CreativeStage, PreloadUpcoming } from "@/components/viewer/CreativeStage";
import type { Ad } from "@/lib/types";

function ad(id: string, videos: string[] = []): Ad {
  return {
    lane: "creative-swipe",
    brand_slug: "memobottle",
    page_name: "memobottle",
    page_id: "1",
    ad_id: id,
    headline: null,
    body: "copy",
    description: null,
    caption: null,
    cta: null,
    cta_type: null,
    is_active: true,
    start_date: "2026-10-10T00:00:00.000Z",
    end_date: null,
    ads_library_link: "https://example.com",
    link_url: null,
    display_format: videos.length ? "VIDEO" : "IMAGE",
    posters: [`media/memobottle/${id}/poster.jpg`],
    has_video: videos.length > 0,
    videos,
  };
}

function Probe({ id }: { id: string }) {
  const media = useMediaRetry(id);
  return createElement(
    "div",
    null,
    createElement("span", { "data-state": true }, media.failed ? "failed" : `nonce-${media.nonce}`),
    createElement("button", { type: "button", onClick: () => media.fail() }, "fail"),
    createElement("button", { type: "button", onClick: () => media.retry() }, "retry"),
    createElement("button", { type: "button", onClick: () => media.markReady() }, "ready")
  );
}

describe("media retry", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
    document.head.querySelectorAll('link[rel="preload"]').forEach((node) => node.remove());
    vi.useRealTimers();
  });

  it("retries twice, then shows a failure that a button can clear", async () => {
    await act(async () => {
      root.render(createElement(Probe, { id: "a" }));
    });
    const click = async (name: string) => {
      const button = [...host.querySelectorAll("button")].find((node) => node.textContent === name);
      await act(async () => {
        button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    };
    const state = () => host.querySelector("[data-state]")?.textContent;

    await click("fail");
    expect(state()).toBe("nonce-1");
    await click("fail");
    expect(state()).toBe("nonce-2");
    expect(MEDIA_AUTO_RETRIES).toBe(2);
    await click("fail");
    expect(state()).toBe("failed");
    await click("retry");
    expect(state()).toBe("nonce-3");
  });

  it("treats a stalled load as a failure and ignores errors after the file is ready", async () => {
    vi.useFakeTimers();
    await act(async () => {
      root.render(createElement(Probe, { id: "stall" }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MEDIA_STALL_MS);
    });
    expect(host.querySelector("[data-state]")?.textContent).toBe("nonce-1");

    const ready = [...host.querySelectorAll("button")].find((node) => node.textContent === "ready");
    await act(async () => {
      ready?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const fail = [...host.querySelectorAll("button")].find((node) => node.textContent === "fail");
    await act(async () => {
      fail?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(MEDIA_STALL_MS);
    });
    expect(host.querySelector("[data-state]")?.textContent).toBe("nonce-1");
  });

  it("shows a retry button instead of a blank image after the automatic retries", async () => {
    const videoRef = { current: null } as RefObject<HTMLVideoElement | null>;
    const pausedByUser = { current: false } as MutableRefObject<boolean>;
    await act(async () => {
      root.render(
        createElement(CreativeStage, {
          ad: ad("poster-only"),
          muted: true,
          onToggleMute: () => {},
          videoRef,
          pausedByUser,
          onPrev: () => {},
          onNext: () => {},
        })
      );
    });

    for (let attempt = 0; attempt < MEDIA_AUTO_RETRIES + 1; attempt += 1) {
      const img = host.querySelector("img");
      expect(img).not.toBeNull();
      await act(async () => {
        img?.dispatchEvent(new Event("error"));
      });
    }
    expect(host.textContent).toContain("This creative didn't load");
    expect(host.textContent).toContain("Retry");
    expect(host.querySelector("img")).toBeNull();
  });

  it("preloads every poster it is given", async () => {
    await act(async () => {
      root.render(
        createElement(PreloadUpcoming, {
          ads: [ad("one"), ad("two"), ad("three")],
        })
      );
    });
    const hrefs = [...document.head.querySelectorAll('link[rel="preload"]')].map((node) =>
      node.getAttribute("href")
    );
    expect(hrefs).toEqual([
      "/media/memobottle/one/poster.jpg",
      "/media/memobottle/two/poster.jpg",
      "/media/memobottle/three/poster.jpg",
    ]    );
  });
});
