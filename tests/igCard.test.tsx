/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IgCardView } from "@/components/viewer/InstagramSection";
import { blankIgCard } from "@/lib/igFeed";

const noop = () => {};

function renderCard(root: Root, card: ReturnType<typeof blankIgCard>) {
  return act(async () => {
    root.render(
      createElement(IgCardView, {
        card,
        onRemove: noop,
        onNote: async () => {},
        onPatch: noop,
        onProduct: noop,
        onCta: noop,
        onToast: noop,
      })
    );
  });
}

describe("Instagram cards do not mount an embed iframe", () => {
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
  });

  it("renders a processing card without an iframe", async () => {
    await renderCard(
      root,
      blankIgCard({
        id: "DgX8fxSR4su",
        url: "https://www.instagram.com/reel/DgX8fxSR4su/",
        kind: "reel",
        status: "processing",
        embed_url: "https://www.instagram.com/reel/DgX8fxSR4su/embed/captioned/",
        shared_at: "2026-12-10T06:00:00.000Z",
        note: "watch later",
      })
    );
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.textContent).toContain("Processing — full copy after the next box run");
    expect(host.textContent).toContain("DgX8fxSR4su");
    expect(host.textContent).toContain("watch later");
    expect(host.textContent).toContain("Preview");
    expect(host.textContent).toContain("Open");
    expect(host.textContent).toContain("Remove");
  });

  it("renders a ready card from our media without an iframe", async () => {
    await renderCard(
      root,
      blankIgCard({
        id: "DgiLWHmOkDa",
        url: "https://www.instagram.com/reel/DgiLWHmOkDa/",
        kind: "reel",
        status: "ready",
        type: "video",
        embed_url: "https://www.instagram.com/reel/DgiLWHmOkDa/embed/captioned/",
        owner_username: "mangiabeneboys",
        poster_url: "/media/ig/DgiLWHmOkDa/poster.jpg",
        slides: [
          {
            type: "video",
            src: "/media/ig/DgiLWHmOkDa/video-1.mp4",
            poster: "/media/ig/DgiLWHmOkDa/poster.jpg",
          },
        ],
        brand: {
          name: "HexClad",
          handle: "hexclad",
          confidence: "high",
          score: 15.5,
          catalog_brand: "hexclad",
          evidence: ["co-author @hexclad"],
        },
        brand_label: "HexClad",
        brand_key: "hexclad",
        account_type: "creator",
        products: [{ name: "Hexclad cookware", kind: "item", sources: ["transcript"], count: 1 }],
        discount_codes: ["SAVE20"],
      })
    );
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("video")).not.toBeNull();
    expect(host.querySelector("video")?.getAttribute("poster")).toBe("/media/ig/DgiLWHmOkDa/poster.jpg");
    expect(host.textContent).toContain("HexClad");
    expect(host.textContent).toContain("@mangiabeneboys");
    expect(host.textContent).toContain("Creator");
    expect(host.textContent).toContain("Code: SAVE20");
    expect(host.textContent).not.toContain("Unknown");
  });
});
