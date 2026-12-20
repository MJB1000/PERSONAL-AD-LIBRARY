import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mergeIg, parseIgFilters, type IgSaveRecord } from "@/lib/igFeed";
import { parseIgSaves } from "@/lib/igSaves";
import type { IgQueueState } from "@/lib/igQueue";

const sample = parseIgSaves(readFileSync("tests/fixtures/ig-saves.sample.json", "utf8"));
if (!sample) throw new Error("sample fixture did not parse");

const emptyQueue: IgQueueState = { items: [], hidden: [] };

function save(partial: Partial<IgSaveRecord> & Pick<IgSaveRecord, "id">): IgSaveRecord {
  return {
    shortcode: partial.id,
    url: `https://www.instagram.com/p/${partial.id}/`,
    source: "share",
    collection: null,
    shared_at: null,
    processed_at: "2026-12-10T00:00:00.000Z",
    status: "ready",
    error: null,
    attempts: 1,
    type: "image",
    owner_username: null,
    owner_full_name: null,
    caption: "",
    posted_at: null,
    hashtags: [],
    paid_partnership: false,
    likes: null,
    views: null,
    video_duration: null,
    poster: null,
    slides: [],
    transcript: "",
    transcript_empty: null,
    tags: null,
    brand: null,
    brand_candidates: [],
    products: [],
    on_screen_text: [],
    ocr: null,
    cta: [],
    links: [],
    discount_codes: [],
    offer_text: [],
    account_type: null,
    account_evidence: [],
    ad_disclosure: [],
    creative: null,
    mentions: [],
    tagged_users: [],
    coauthors: [],
    location: null,
    extract: null,
    ...partial,
  };
}

describe("mergeIg", () => {
  it("turns a queue-only row into a processing card and omits the transcript", () => {
    const feed = mergeIg(
      {
        items: [
          {
            id: "AbCdEf123",
            url: "https://www.instagram.com/reel/AbCdEf123/",
            kind: "reel",
            note: "watch later",
            shared_at: "2026-12-10T06:00:00.000Z",
            source: "paste",
          },
        ],
        hidden: [],
      },
      { items: {} }
    );
    expect(feed.total).toBe(1);
    expect(feed.processing).toBe(1);
    expect(feed.items[0]).toMatchObject({
      id: "AbCdEf123",
      status: "processing",
      kind: "reel",
      note: "watch later",
      embed_url: "https://www.instagram.com/reel/AbCdEf123/embed/captioned/",
      has_transcript: false,
    });
    expect(feed.items[0]).not.toHaveProperty("transcript");
  });

  it("merges the box sample, hides imported ids, and prefers the queue note", () => {
    const open = mergeIg(emptyQueue, sample!);
    expect(open.items.map((item) => item.id)).toEqual(["ZZZZZZnotreal", "DgqPiAtkqjz", "DgiLWHmOkDa"]);
    const reel = open.items.find((item) => item.id === "DgiLWHmOkDa");
    expect(reel).toMatchObject({
      status: "ready",
      kind: "reel",
      embed_url: "https://www.instagram.com/reel/DgiLWHmOkDa/embed/captioned/",
      owner_username: "mangiabeneboys",
      paid_partnership: true,
      views: 21588,
      likes: null,
      has_transcript: true,
      transcript_empty: false,
      poster_url: "/media/ig/DgiLWHmOkDa/poster.jpg",
    });
    expect(reel?.slides[0]).toEqual({
      type: "video",
      src: "/media/ig/DgiLWHmOkDa/video-1.mp4",
      poster: "/media/ig/DgiLWHmOkDa/poster.jpg",
    });
    expect(JSON.stringify(open.items)).not.toContain("full gallery where the space");
    expect(open.items.find((item) => item.id === "DgiLWHmOkDa")).toMatchObject({
      brand_label: "HexClad",
      brand_key: "hexclad",
      account_type: "creator",
    });
    expect(open.items.find((item) => item.id === "ZZZZZZnotreal")?.status).toBe("processing");
    expect(open.collections).toEqual(["Ad Inspo"]);

    const noted = mergeIg(
      {
        items: [
          {
            id: "DgqPiAtkqjz",
            url: "https://www.instagram.com/p/DgqPiAtkqjz/",
            kind: "p",
            note: "queue wins",
            shared_at: "2026-12-10T07:00:00.000Z",
            source: "paste",
          },
        ],
        hidden: ["DgiLWHmOkDa", "ZZZZZZnotreal"],
      },
      sample!
    );
    expect(noted.items.map((item) => item.id)).toEqual(["DgqPiAtkqjz"]);
    expect(noted.items[0]).toMatchObject({
      note: "queue wins",
      collection: "Ad Inspo",
      status: "ready",
      type: "carousel",
      shared_at: "2026-12-10T07:00:00.000Z",
      transcript_empty: true,
      has_transcript: false,
    });
    expect(noted.items[0].slides).toHaveLength(4);
  });

  it("marks unavailable and failed only after three attempts", () => {
    const feed = mergeIg(emptyQueue, {
      items: {
        aaaaa: save({ id: "aaaaa", status: "unavailable", attempts: 3, processed_at: "2026-12-10T01:00:00.000Z" }),
        bbbbb: save({ id: "bbbbb", status: "unavailable", attempts: 2, processed_at: "2026-12-10T02:00:00.000Z" }),
        ccccc: save({ id: "ccccc", status: "failed", attempts: 3, processed_at: "2026-12-10T03:00:00.000Z" }),
      },
    });
    const byId = Object.fromEntries(feed.items.map((item) => [item.id, item.status]));
    expect(byId).toEqual({ aaaaa: "unavailable", bbbbb: "processing", ccccc: "failed" });
  });

  it("drops media keys that are not ig object keys", () => {
    const feed = mergeIg(emptyQueue, {
      items: {
        AbCdEf123: save({
          id: "AbCdEf123",
          type: "carousel",
          poster: "ig/AbCdEf123/../poster.jpg",
          slides: [
            { type: "image", src: "https://cdn.example/secret.jpg" },
            { type: "video", src: "ig/AbCdEf123/video-1.mp4", poster: "ig/AbCdEf123/poster.jpg" },
            { type: "video", src: "ig/AbCdEf123/video-1.webm" },
          ],
        }),
      },
    });
    expect(feed.items[0].poster_url).toBeNull();
    expect(feed.items[0].slides).toEqual([
      {
        type: "video",
        src: "/media/ig/AbCdEf123/video-1.mp4",
        poster: "/media/ig/AbCdEf123/poster.jpg",
      },
    ]);
  });

  it("filters and counts facets without returning transcript text", () => {
    const filters = parseIgFilters(
      new URLSearchParams("q=café&hook=not-a-hook,demo&format=carousel&offer=sale/limited time")
    );
    expect(filters.hooks).toEqual(["demo"]);
    expect(filters.format).toBe("carousel");
    const withAccent = {
      items: {
        ...sample!.items,
        CafeAbCdE: save({
          id: "CafeAbCdE",
          caption: "Café menu",
          type: "carousel",
          processed_at: "2026-12-11T00:00:00.000Z",
          tags: {
            hook: "demo",
            angles: [],
            offer: ["sale/limited time"],
            format: "image",
            production: "produced",
            source: "rules",
          },
        }),
      },
    };
    const feed = mergeIg(emptyQueue, withAccent, filters);
    expect(feed.items.map((item) => item.id)).toEqual(["CafeAbCdE"]);
    expect(JSON.stringify(feed.items)).not.toContain("full gallery where the space");

    const all = mergeIg(emptyQueue, sample!);
    expect(all.facets.hook.demo).toBe(2);
    expect(all.facets.format.video).toBe(1);
    expect(all.facets.format.carousel).toBe(1);
    expect(all.facets.collection["Ad Inspo"]).toBe(1);
    expect(all.facets.offer.none).toBeGreaterThan(0);

    const demo = mergeIg(emptyQueue, sample!, parseIgFilters(new URLSearchParams("hook=demo")));
    expect(demo.total).toBe(2);
    expect(demo.facets.format.carousel).toBe(1);
    expect(demo.facets.hook.demo).toBe(2);

    const none = mergeIg(emptyQueue, sample!, parseIgFilters(new URLSearchParams("offer=none")));
    expect(none.items.map((item) => item.id).sort()).toEqual(["DgiLWHmOkDa", "ZZZZZZnotreal"]);

    const ignored = mergeIg(emptyQueue, sample!, parseIgFilters(new URLSearchParams("hook=nope&format=poster")));
    expect(ignored.total).toBe(3);
  });

  it("searches and filters extracted fields, and canonicalises urls without an inline embed", () => {
    const all = mergeIg(emptyQueue, sample!);
    const reel = all.items.find((item) => item.id === "DgiLWHmOkDa");
    expect(reel?.brand_key).toBe("hexclad");
    expect(reel?.brand_label).toBe("HexClad");
    expect(reel?.products.map((product) => product.name)).toEqual(["decadent chocolate", "Hexclad cookware"]);
    expect(reel?.on_screen_text).toContain("SSANDRO");
    expect(reel?.creative?.hook_text).toContain("dinner parties");
    expect(reel).not.toHaveProperty("transcript");
    expect(all.items.find((item) => item.id === "ZZZZZZnotreal")).toMatchObject({
      brand: null,
      brand_key: null,
      products: [],
      discount_codes: [],
      account_type: null,
    });

    const ocr = mergeIg(emptyQueue, sample!, parseIgFilters(new URLSearchParams("q=ssandro")));
    expect(ocr.items.map((item) => item.id)).toEqual(["DgiLWHmOkDa"]);
    const product = mergeIg(emptyQueue, sample!, parseIgFilters(new URLSearchParams({ product: "Hexclad cookware" })));
    expect(product.items.map((item) => item.id)).toEqual(["DgiLWHmOkDa"]);
    const creator = mergeIg(emptyQueue, sample!, parseIgFilters(new URLSearchParams("account=creator")));
    expect(creator.items.map((item) => item.id)).toEqual(["DgiLWHmOkDa"]);
    const shop = mergeIg(emptyQueue, sample!, parseIgFilters(new URLSearchParams("cta=shop now")));
    expect(shop.items.map((item) => item.id)).toEqual(["DgqPiAtkqjz"]);
    expect(shop.facets.brand.find((item) => item.key === "hexclad")?.count).toBe(1);
    const none = mergeIg(emptyQueue, sample!, parseIgFilters(new URLSearchParams("brand=none")));
    expect(none.items.map((item) => item.id)).toEqual(["ZZZZZZnotreal"]);
    const ugc = mergeIg(emptyQueue, sample!, parseIgFilters(new URLSearchParams("format=ugc")));
    expect(ugc.items.map((item) => item.id)).toEqual(["DgiLWHmOkDa"]);
    expect(all.facets.format.ugc).toBe(1);
    expect(all.facets.account).toEqual({ brand: 1, creator: 1 });
    expect(all.facets.cta["shop now"]).toBe(1);
    expect(all.facets.code).toBe(0);
    expect(all.facets.product.some((item) => item.key === "hexclad cookware" && item.count === 1)).toBe(true);

    const unknown = mergeIg(
      emptyQueue,
      sample!,
      parseIgFilters(new URLSearchParams("brand=not a brand&account=nope&cta=buy now&code=0&product="))
    );
    expect(unknown.total).toBe(3);

    const coded = mergeIg(
      emptyQueue,
      {
        items: {
          CodeAbCd12: save({
            id: "CodeAbCd12",
            caption: "use this",
            discount_codes: ["SAVE20"],
            links: [{ url: "https://hexclad.com/holiday", source: "caption" }],
            processed_at: "2026-12-12T00:00:00.000Z",
          }),
        },
      },
      parseIgFilters(new URLSearchParams("q=save20&code=1"))
    );
    expect(coded.items.map((item) => item.id)).toEqual(["CodeAbCd12"]);
    expect(coded.items[0].links).toEqual([{ host: "hexclad.com", href: "https://hexclad.com/holiday" }]);
    expect(coded.facets.code).toBe(1);

    const queued = mergeIg(
      {
        items: [
          {
            id: "DgX8fxSR4su",
            url: "https://www.instagram.com/reel/DgX8fxSR4su/?igsh=MTIzNDU2&utm_source=qr",
            kind: "reel",
            note: "",
            shared_at: "2026-12-10T08:00:00.000Z",
            source: "android",
          },
          {
            id: "notapost01",
            url: "https://example.com/not-a-post",
            kind: "p",
            note: "",
            shared_at: "2026-12-10T07:00:00.000Z",
            source: "paste",
          },
        ],
        hidden: [],
      },
      { items: {} }
    );
    const live = queued.items.find((item) => item.id === "DgX8fxSR4su");
    expect(live).toMatchObject({
      status: "processing",
      url: "https://www.instagram.com/reel/DgX8fxSR4su/",
      embed_url: "https://www.instagram.com/reel/DgX8fxSR4su/embed/captioned/",
      brand_key: null,
    });
    expect(JSON.stringify(live)).not.toContain("<iframe");
    expect(queued.items.find((item) => item.id === "notapost01")).toMatchObject({
      url: "https://example.com/not-a-post",
      embed_url: null,
    });
    const redirected = mergeIg(emptyQueue, {
      items: {
        DgX8fxSR4su: save({
          id: "DgX8fxSR4su",
          url: "https://www.instagram.com/accounts/login/?next=%2Freel%2FDgX8fxSR4su%2F",
        }),
      },
    });
    expect(redirected.items[0]).toMatchObject({
      url: "https://www.instagram.com/reel/DgX8fxSR4su/",
      kind: "reel",
    });
  });
});
