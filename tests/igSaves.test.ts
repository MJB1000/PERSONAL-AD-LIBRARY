import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IG_SAVES_PATH, parseIgSaves, readIgSaves, resetIgSavesCache } from "@/lib/igSaves";
import { installFakeR2, type FakeR2 } from "./fakeR2";
import { GET as transcript } from "@/app/api/ig/transcript/route";
import { GET as saves } from "@/app/api/ig/saves/route";

const sample = readFileSync("tests/fixtures/ig-saves.sample.json", "utf8");

describe("ig saves loader", () => {
  let fake: FakeR2;
  let restore: () => void;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const env = process.env.NODE_ENV;
  const setNodeEnv = (value: string | undefined) => {
    (process.env as Record<string, string | undefined>).NODE_ENV = value;
  };

  beforeEach(() => {
    delete process.env.VIEWER_PASSWORD;
    process.env.R2_ACCOUNT_ID = "test-account";
    process.env.R2_ACCESS_KEY_ID = "test-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret";
    process.env.R2_BUCKET = "test-bucket";
    resetIgSavesCache();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T00:00:00.000Z"));
    const installed = installFakeR2();
    fake = installed.fake;
    restore = () => installed.spy.mockRestore();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    restore();
    errorSpy.mockRestore();
    resetIgSavesCache();
    vi.useRealTimers();
    setNodeEnv(env);
    process.env.R2_BUCKET = "test-bucket";
  });

  it("treats a missing file as empty and a corrupt file as empty, logged once", async () => {
    expect((await readIgSaves()).source).toBe("missing");
    fake.seed(IG_SAVES_PATH, "{");
    vi.setSystemTime(new Date("2026-12-10T00:00:20.000Z"));
    expect((await readIgSaves()).source).toBe("corrupt");
    vi.setSystemTime(new Date("2026-12-10T00:00:40.000Z"));
    expect((await readIgSaves()).items).toEqual({});
    const corruptLogs = errorSpy.mock.calls.filter((call: unknown[]) => String(call[0]).includes("corrupt"));
    expect(corruptLogs).toHaveLength(1);
  });

  it("caches a production read for 15 seconds and skips the cache in development", async () => {
    expect((await readIgSaves()).source).toBe("missing");
    fake.seed(IG_SAVES_PATH, sample);
    expect((await readIgSaves()).source).toBe("missing");

    vi.setSystemTime(new Date("2026-12-10T00:00:16.000Z"));
    const fresh = await readIgSaves();
    expect(fresh.source).toBe("primary");
    expect(fresh.items.DgiLWHmOkDa?.owner_username).toBe("mangiabeneboys");
    expect(parseIgSaves(sample)?.items.DgqPiAtkqjz.collection).toBe("Ad Inspo");

    resetIgSavesCache();
    setNodeEnv("development");
    fake.objects.delete(IG_SAVES_PATH);
    expect((await readIgSaves()).source).toBe("missing");
    fake.seed(IG_SAVES_PATH, sample);
    expect((await readIgSaves()).source).toBe("primary");
  });

  it("serves the merged feed and a transcript", async () => {
    fake.seed(IG_SAVES_PATH, sample);
    const list = await saves(new Request("http://localhost/api/ig/saves?q=hexclad&format=carousel"));
    expect(list.status).toBe(200);
    expect(list.headers.get("Cache-Control")).toBe("no-store");
    const body = await list.json();
    expect(body.items.map((item: { id: string }) => item.id)).toEqual(["DgqPiAtkqjz"]);
    expect(JSON.stringify(body.items)).not.toContain("full gallery where the space");

    const text = await transcript(new Request("http://localhost/api/ig/transcript?id=DgiLWHmOkDa"));
    expect(text.status).toBe(200);
    const transcriptBody = await text.json();
    expect(transcriptBody.id).toBe("DgiLWHmOkDa");
    expect(transcriptBody.transcript).toContain("most incredible dinner parties");
    expect(Object.keys(transcriptBody)).toEqual(["id", "transcript"]);

    const missing = await transcript(new Request("http://localhost/api/ig/transcript?id=AbCdEf123"));
    expect(missing.status).toBe(404);

    delete process.env.R2_BUCKET;
    resetIgSavesCache();
    const locked = await saves(new Request("http://localhost/api/ig/saves"));
    expect(locked.status).toBe(503);
  });
});

describe("parseIgSaves extracted fields", () => {
  it("keeps old records and drops values of the wrong type", () => {
    const parsed = parseIgSaves(sample);
    expect(parsed?.items.DgiLWHmOkDa.views).toBe(21588);
    expect(parsed?.items.DgiLWHmOkDa.owner_username).toBe("mangiabeneboys");
    expect(parsed?.items.DgiLWHmOkDa.transcript).toContain("full gallery");
    expect(parsed?.items.DgiLWHmOkDa.brand).toMatchObject({
      name: "HexClad",
      handle: "hexclad",
      confidence: "high",
      catalog_brand: "hexclad",
    });
    expect(parsed?.items.DgiLWHmOkDa.products).toHaveLength(2);
    expect(parsed?.items.DgqPiAtkqjz.collection).toBe("Ad Inspo");
    expect(parsed?.items.DgqPiAtkqjz.slides).toHaveLength(4);
    expect(parsed?.items.DgqPiAtkqjz.account_type).toBe("brand");
    expect(parsed?.items.DgqPiAtkqjz.cta[0]?.type).toBe("shop now");
    expect(parsed?.items.ZZZZZZnotreal).toMatchObject({
      status: "unavailable",
      caption: "",
      transcript: "",
      brand: null,
      products: [],
      cta: [],
      discount_codes: [],
      on_screen_text: [],
      account_type: null,
      creative: null,
      extract: null,
    });
    expect(parsed?.items.ZZZZZZnotreal).not.toHaveProperty("secret");

    const messy = parseIgSaves(
      JSON.stringify({
        items: {
          AbCdEf123: {
            url: "https://www.instagram.com/p/AbCdEf123/",
            status: "ready",
            caption: "hi",
            secret: "nope-secret",
            brand: { name: "  HexClad ", handle: "@hexclad", confidence: "low", score: "15", catalog_brand: "hexclad", evidence: [" posted ", 4] },
            brand_candidates: "nope",
            products: [
              { name: " pan ", kind: "item", sources: ["caption", 4], count: 2 },
              { name: "skip", kind: "bundle" },
            ],
            on_screen_text: [`  ${"x".repeat(200)}`, 3],
            discount_codes: ["save20", "bad code", 1],
            account_type: 4,
            cta: [
              { type: "shop now", source: "caption", text: " Shop " },
              { type: "buy", source: "caption", text: "no" },
            ],
            links: [
              { url: "https://hexclad.com/sale", source: "caption" },
              { url: "not a url", source: "caption" },
            ],
            creative: { format: ["talking head", "nope"], hook_text: " Hello ", hook_source: "caption", has_speech: "yes", faces: "1/6" },
            extract: { version: 2, at: "2026-12-10T13:30:37Z" },
          },
        },
      })
    );
    const row = messy?.items.AbCdEf123;
    expect(row?.brand).toMatchObject({ name: "HexClad", handle: "hexclad", confidence: null, score: null, catalog_brand: "hexclad" });
    expect(row?.brand?.evidence).toEqual(["posted"]);
    expect(row?.brand_candidates).toEqual([]);
    expect(row?.products).toEqual([{ name: "pan", kind: "item", sources: ["caption"], count: 2 }]);
    expect(row?.on_screen_text).toEqual(["x".repeat(160)]);
    expect(row?.discount_codes).toEqual(["SAVE20"]);
    expect(row?.account_type).toBeNull();
    expect(row?.cta).toEqual([{ type: "shop now", source: "caption", text: "Shop" }]);
    expect(row?.links[1]?.url).toBe("not a url");
    expect(row?.creative).toMatchObject({ format: ["talking head"], hook_text: "Hello", hook_source: "caption", has_speech: null, faces: "1/6" });
    expect(row?.extract).toBeNull();
    expect(row).not.toHaveProperty("secret");
    expect(JSON.stringify(row)).not.toContain("nope-secret");
  });
});
