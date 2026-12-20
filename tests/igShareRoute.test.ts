import { PutObjectCommand } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IG_QUEUE_PATH, parseIgQueue } from "@/lib/igQueue";
import { resetIgShareFailures } from "@/lib/igShareAuth";
import { installFakeR2, type FakeR2 } from "./fakeR2";
import { GET, POST } from "@/app/api/ig-share/route";

const TOKEN = "ig-share-test-token-0123456789";
const REEL = "https://www.instagram.com/reel/AbCdEf123/?igsh=abc";

function share(init: { headers?: Record<string, string>; body?: BodyInit | null; method?: string } = {}) {
  return POST(
    new Request("http://localhost/api/ig-share", {
      method: "POST",
      headers: init.headers,
      body: init.body ?? undefined,
    })
  );
}

describe("POST /api/ig-share", () => {
  let fake: FakeR2;
  let restore: () => void;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    delete process.env.VIEWER_PASSWORD;
    process.env.R2_ACCOUNT_ID = "test-account";
    process.env.R2_ACCESS_KEY_ID = "test-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret";
    process.env.R2_BUCKET = "test-bucket";
    process.env.IG_SHARE_TOKEN = TOKEN;
    resetIgShareFailures();
    const installed = installFakeR2();
    fake = installed.fake;
    restore = () => installed.spy.mockRestore();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    restore();
    errorSpy.mockRestore();
    logSpy.mockRestore();
    delete process.env.IG_SHARE_TOKEN;
    resetIgShareFailures();
  });

  function logsStayQuiet() {
    const dumped = JSON.stringify(errorSpy.mock.calls) + JSON.stringify(logSpy.mock.calls);
    expect(dumped).not.toContain(TOKEN);
    expect(dumped.toLowerCase()).not.toContain("authorization");
  }

  it("returns 503 when the share token is unset or too short", async () => {
    delete process.env.IG_SHARE_TOKEN;
    const unset = await share({
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: REEL }),
    });
    expect(unset.status).toBe(503);
    expect(await unset.json()).toEqual({ error: "Sharing is not set up yet." });

    process.env.IG_SHARE_TOKEN = "too-short";
    const short = await share({
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ url: REEL }),
    });
    expect(short.status).toBe(503);
    expect(fake.objects.has(IG_QUEUE_PATH)).toBe(false);
  });

  it("returns 401 for a missing or wrong token and does not log it", async () => {
    const missing = await share({
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: REEL }),
    });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: "Unauthorized" });

    const wrong = await share({
      headers: { "content-type": "application/json", authorization: "Bearer not-the-token-0123456789" },
      body: JSON.stringify({ url: REEL }),
    });
    expect(wrong.status).toBe(401);
    expect(fake.objects.has(IG_QUEUE_PATH)).toBe(false);
    logsStayQuiet();
  });

  it("queues with a bearer token", async () => {
    const res = await share({
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ url: REEL, note: "from the phone" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      id: "AbCdEf123",
      status: "queued",
      message: "Saved to Ad Archive",
    });
    expect(parseIgQueue(fake.objects.get(IG_QUEUE_PATH)?.body ?? "")?.items[0]).toMatchObject({
      id: "AbCdEf123",
      url: "https://www.instagram.com/reel/AbCdEf123/",
      source: "shortcut",
      note: "from the phone",
    });
    logsStayQuiet();
  });

  it("queues with the share header", async () => {
    const res = await share({
      headers: { "content-type": "application/json", "x-ig-share-token": TOKEN },
      body: JSON.stringify({ url: "https://www.instagram.com/p/DgqPiAtkqjz/" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, id: "DgqPiAtkqjz", status: "queued" });
  });

  it("accepts a form body and a text body with a reel link amid words", async () => {
    const form = await share({
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: TOKEN,
        text: `Check out this reel ${REEL} from today`,
        note: "form note",
      }).toString(),
    });
    expect(form.status).toBe(200);
    expect(await form.json()).toMatchObject({ id: "AbCdEf123", status: "queued" });

    const plain = await share({
      headers: { "content-type": "text/plain", "x-ig-share-token": TOKEN },
      body: "words around https://www.instagram.com/reel/ZZZZZZnotreal/?igsh=1 the link",
    });
    expect(plain.status).toBe(200);
    expect(await plain.json()).toMatchObject({
      ok: true,
      id: "ZZZZZZnotreal",
      status: "queued",
      message: "Saved to Ad Archive",
    });
  });

  it("accepts multipart form data", async () => {
    const body = new FormData();
    body.set("token", TOKEN);
    body.set("text", "https://www.instagram.com/tv/AbCdEf123/");
    body.set("note", "multipart");
    const res = await share({ body });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: "AbCdEf123", status: "queued" });
    expect(parseIgQueue(fake.objects.get(IG_QUEUE_PATH)?.body ?? "")?.items[0]?.kind).toBe("tv");
  });

  it("returns 400 when there is no Instagram link and 413 when the body is too big", async () => {
    const missing = await share({
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ text: "just a profile https://www.instagram.com/someuser/" }),
    });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "No Instagram post or reel link found." });

    const huge = await share({
      headers: { "content-type": "text/plain", "x-ig-share-token": TOKEN },
      body: `https://www.instagram.com/reel/AbCdEf123/ ${"x".repeat(16 * 1024)}`,
    });
    expect(huge.status).toBe(413);
    expect(fake.objects.has(IG_QUEUE_PATH)).toBe(false);
  });

  it("dedupes to updated and rejects a long note", async () => {
    const headers = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
    const first = await share({ headers, body: JSON.stringify({ url: REEL, note: "one" }) });
    expect((await first.json()).status).toBe("queued");
    const second = await share({ headers, body: JSON.stringify({ url: REEL, note: "two" }) });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      id: "AbCdEf123",
      status: "updated",
      message: "Updated note in Ad Archive",
    });
    expect(parseIgQueue(fake.objects.get(IG_QUEUE_PATH)?.body ?? "")?.items).toHaveLength(1);
    expect(parseIgQueue(fake.objects.get(IG_QUEUE_PATH)?.body ?? "")?.items[0]?.note).toBe("two");

    const long = await share({
      headers,
      body: JSON.stringify({ url: REEL, note: "n".repeat(501) }),
    });
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ error: "Note is too long" });
    expect(parseIgQueue(fake.objects.get(IG_QUEUE_PATH)?.body ?? "")?.items[0]?.note).toBe("two");
  });

  it("returns 409 for a corrupt queue and 502 when storage fails", async () => {
    fake.seed(IG_QUEUE_PATH, "{");
    const corrupt = await share({
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ url: REEL }),
    });
    expect(corrupt.status).toBe(409);
    expect(fake.objects.get(IG_QUEUE_PATH)?.body).toBe("{");

    fake.objects.delete(IG_QUEUE_PATH);
    const original = fake.send.bind(fake);
    fake.send = async (command) => {
      if (command instanceof PutObjectCommand) throw new Error("boom");
      return original(command);
    };
    const failed = await share({
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ url: REEL }),
    });
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: "Could not save, try again" });
    logsStayQuiet();
  });

  it("returns 429 after 20 bad tokens from one address", async () => {
    for (let i = 0; i < 20; i += 1) {
      const res = await share({
        headers: {
          "content-type": "application/json",
          authorization: "Bearer wrong-token-0123456789abcd",
          "x-forwarded-for": "203.0.113.9",
        },
        body: JSON.stringify({ url: REEL }),
      });
      expect(res.status).toBe(401);
    }
    const blocked = await share({
      headers: {
        "content-type": "application/json",
        authorization: "Bearer wrong-token-0123456789abcd",
        "x-forwarded-for": "203.0.113.9",
      },
      body: JSON.stringify({ url: REEL }),
    });
    expect(blocked.status).toBe(429);
  });

  it("resolves a share link to a canonical id and keeps the share id when that fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "https://www.instagram.com/p/DgqPiAtkqjz/?igsh=zzz" } })
      )
      .mockRejectedValueOnce(new Error("down"));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const headers = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
      const ok = await share({
        headers,
        body: JSON.stringify({ url: "https://www.instagram.com/share/p/DgqPiAtkqjz/?igsh=abc" }),
      });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ ok: true, id: "DgqPiAtkqjz", status: "queued" });
      expect(parseIgQueue(fake.objects.get(IG_QUEUE_PATH)?.body ?? "")?.items[0]).toMatchObject({
        id: "DgqPiAtkqjz",
        url: "https://www.instagram.com/p/DgqPiAtkqjz/",
      });

      const failed = await share({
        headers,
        body: JSON.stringify({ url: "https://www.instagram.com/share/reel/ZZZZZZnotreal/" }),
      });
      expect(failed.status).toBe(200);
      expect(await failed.json()).toMatchObject({ id: "share-ZZZZZZnotreal", status: "queued" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("answers GET with 405", async () => {
    const res = GET();
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("POST");
  });
});
