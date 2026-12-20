import { afterEach, describe, expect, it, vi } from "vitest";
import {
  advanceHref,
  neighborHref,
  readBrowseList,
  writeBrowseList,
  type BrowseList,
} from "@/lib/browseList";
import { removedKey } from "@/lib/removals";

const list: BrowseList = {
  returnHref: "/",
  entries: [
    { lane: "creative-swipe", brand_slug: "nobiggie", ad_id: "1" },
    { lane: "creative-swipe", brand_slug: "becks-broth", ad_id: "2" },
    { lane: "creative-swipe", brand_slug: "fxd", ad_id: "3" },
  ],
};

describe("browse list navigation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("walks the filtered list and skips hidden ads", () => {
    const hidden = new Set([removedKey("becks-broth", "2")]);
    const current = { brand_slug: "nobiggie", ad_id: "1" };
    expect(neighborHref(list, current, 1, hidden)).toBe(
      "/ads/creative-swipe/fxd/3"
    );
    expect(neighborHref(list, current, -1, new Set())).toBeNull();
    expect(
      advanceHref(list, { brand_slug: "fxd", ad_id: "3" }, new Set(), "/fallback")
    ).toBe("/ads/creative-swipe/becks-broth/2");
    expect(advanceHref(null, current, new Set(), "https://evil.example")).toBe("/");
  });

  it("round-trips the list and drops unsafe entries", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };
    vi.stubGlobal("window", { sessionStorage: storage });
    vi.stubGlobal("sessionStorage", storage);

    writeBrowseList({
      returnHref: "//evil.example",
      entries: [
        ...list.entries,
        { lane: "../x", brand_slug: "nobiggie", ad_id: "1" },
      ],
    });
    const read = readBrowseList();
    expect(read?.returnHref).toBe("/");
    expect(read?.entries).toHaveLength(3);
  });
});
