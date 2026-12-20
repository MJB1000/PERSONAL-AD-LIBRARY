import { PutObjectCommand } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IG_QUEUE_PATH, parseIgQueue } from "@/lib/igQueue";
import { installFakeR2, type FakeR2 } from "./fakeR2";
import { POST } from "@/app/api/ig/queue/route";

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/ig/queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

describe("POST /api/ig/queue", () => {
  let fake: FakeR2;
  let restore: () => void;
  let spy: ReturnType<typeof installFakeR2>["spy"];

  beforeEach(() => {
    delete process.env.VIEWER_PASSWORD;
    process.env.R2_ACCOUNT_ID = "test-account";
    process.env.R2_ACCESS_KEY_ID = "test-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret";
    process.env.R2_BUCKET = "test-bucket";
    const installed = installFakeR2();
    fake = installed.fake;
    spy = installed.spy;
    restore = () => installed.spy.mockRestore();
  });

  afterEach(() => {
    restore();
  });

  it("creates a missing queue, then removes the item into hidden", async () => {
    const queued = await post({
      action: "add",
      url: "https://www.instagram.com/p/DgqPiAtkqjz/?igsh=smoke",
      note: " smoke test ",
      source: "paste",
    });
    expect(queued.status).toBe(200);
    const body = await queued.json();
    expect(body.status).toBe("queued");
    expect(body.items_count).toBe(1);
    expect(body.item).toMatchObject({
      id: "DgqPiAtkqjz",
      note: "smoke test",
      kind: "p",
      source: "paste",
      url: "https://www.instagram.com/p/DgqPiAtkqjz/",
    });

    const put = spy.mock.calls.map((call) => call[0]).find((command) => command instanceof PutObjectCommand) as
      | PutObjectCommand
      | undefined;
    expect(put?.input.Key).toBe(IG_QUEUE_PATH);
    expect(put?.input.IfNoneMatch).toBe("*");
    expect(put?.input.ContentType).toBe("application/json");
    expect(put?.input.CacheControl).toBe("no-store");

    const stored = parseIgQueue(fake.objects.get(IG_QUEUE_PATH)?.body ?? "");
    expect(stored?.items[0]?.note).toBe("smoke test");

    const removed = await post({ action: "remove", id: "DgqPiAtkqjz" });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ status: "removed", items_count: 0, item: null });
    expect(parseIgQueue(fake.objects.get(IG_QUEUE_PATH)?.body ?? "")?.hidden).toEqual(["DgqPiAtkqjz"]);
  });

  it("retries a 412 and refuses to overwrite a corrupt object", async () => {
    fake.failPuts = 1;
    const queued = await post({
      action: "add",
      text: "https://www.instagram.com/reel/AbCdEf123/",
      source: "android",
    });
    expect(queued.status).toBe(200);
    expect((await queued.json()).item.source).toBe("android");

    fake.seed(IG_QUEUE_PATH, "not-json");
    const refused = await post({ action: "add", url: "https://www.instagram.com/p/DgqPiAtkqjz/" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ source: "corrupt" });
    expect(fake.objects.get(IG_QUEUE_PATH)?.body).toBe("not-json");
  });

  it("rejects a bad body, a long note, and an unknown source", async () => {
    expect((await post({ action: "add" })).status).toBe(400);
    expect((await post({ action: "nope" })).status).toBe(400);
    expect((await post({ action: "remove", id: "bad" })).status).toBe(400);
    const long = await post({
      action: "add",
      url: "https://www.instagram.com/p/DgqPiAtkqjz/",
      note: "x".repeat(501),
    });
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ error: "Note is too long" });
    const source = await post({
      action: "add",
      url: "https://www.instagram.com/p/DgqPiAtkqjz/",
      source: "shortcut",
    });
    expect(source.status).toBe(400);
    expect(fake.objects.has(IG_QUEUE_PATH)).toBe(false);
  });

  it("resolves a share link before queueing and does not fetch a normal post", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://www.instagram.com/reel/AbCdEf123/?igsh=zzz" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const resolved = await post({
        action: "add",
        url: "https://www.instagram.com/share/reel/AbCdEf123/?igsh=1",
        source: "paste",
      });
      expect(resolved.status).toBe(200);
      expect((await resolved.json()).item).toMatchObject({
        id: "AbCdEf123",
        url: "https://www.instagram.com/reel/AbCdEf123/",
        kind: "reel",
      });
      expect(fetchMock).toHaveBeenCalled();

      fetchMock.mockClear();
      const plain = await post({
        action: "add",
        url: "https://www.instagram.com/p/ZZZZZZnotreal/",
        source: "paste",
      });
      expect(plain.status).toBe(200);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
