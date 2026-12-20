import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { sessionToken } from "@/lib/auth";

const authState = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
}));

const send = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "viewer_session" && authState.cookie
        ? { name, value: authState.cookie }
        : undefined,
  }),
}));

vi.mock("@/lib/r2", async () => {
  const actual = await vi.importActual<typeof import("@/lib/r2")>("@/lib/r2");
  return {
    ...actual,
    isR2Configured: () => true,
    getR2Bucket: () => "test-bucket",
    getR2Client: () => ({ send }),
  };
});

import { MEDIA_CACHE_CONTROL } from "@/lib/mediaCache";
import { GET, HEAD, preferredRegion } from "@/app/api/media/[...path]/route";

function ctx(path: string[]) {
  return { params: Promise.resolve({ path }) };
}

function webStream(parts: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
}

describe("GET /api/media", () => {
  beforeEach(() => {
    send.mockReset();
    process.env.VIEWER_PASSWORD = "test-password";
    authState.cookie = sessionToken("test-password");
  });

  afterEach(() => {
    delete process.env.VIEWER_PASSWORD;
    authState.cookie = undefined;
  });

  it("serves an Instagram save copied into the bucket", async () => {
    send.mockResolvedValue({
      Body: {
        transformToWebStream: () => webStream([new Uint8Array([7, 7, 7])]),
      },
      ContentType: "video/mp4",
      ContentLength: 3,
      ETag: '"ig-video"',
      AcceptRanges: "bytes",
    });

    const res = await GET(
      new Request("http://localhost/api/media/ig/DgiLWHmOkDa/video-1.mp4"),
      ctx(["ig", "DgiLWHmOkDa", "video-1.mp4"])
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("video/mp4");
    const command = send.mock.calls[0]?.[0] as GetObjectCommand;
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect(command.input.Key).toBe("ig/DgiLWHmOkDa/video-1.mp4");
  });

  it("runs in Sydney", () => {
    expect(preferredRegion).toBe("syd1");
  });

  it("streams the object and marks a full response immutable", async () => {
    const first = new Uint8Array([1, 2]);
    const second = new Uint8Array([3, 4, 5]);
    send.mockResolvedValue({
      Body: {
        transformToWebStream: () => webStream([first, second]),
        transformToByteArray: () => {
          throw new Error("buffered the object");
        },
      },
      ContentType: "image/jpeg",
      ContentLength: 5,
      ETag: '"poster"',
      AcceptRanges: "bytes",
    });

    const res = await GET(
      new Request("http://localhost/api/media/memobottle/1/poster.jpg"),
      ctx(["memobottle", "1", "poster.jpg"])
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(MEDIA_CACHE_CONTROL);
    expect(res.headers.get("Vercel-CDN-Cache-Control")).toBe(MEDIA_CACHE_CONTROL);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
    const command = send.mock.calls[0]?.[0] as GetObjectCommand;
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect(command.input.Key).toBe("memobottle/1/poster.jpg");
    expect(command.input.Range).toBeUndefined();
  });

  it("forwards Range and does not cache the partial as the object", async () => {
    send.mockResolvedValue({
      Body: {
        transformToWebStream: () => webStream([new Uint8Array([9, 9])]),
      },
      ContentType: "video/mp4",
      ContentLength: 2,
      ContentRange: "bytes 0-1/1000",
      ETag: '"video"',
      AcceptRanges: "bytes",
    });

    const res = await GET(
      new Request("http://localhost/api/media/memobottle/1/video.mp4", {
        headers: { Range: "bytes=0-1" },
      }),
      ctx(["memobottle", "1", "video.mp4"])
    );

    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Range")).toBe("bytes 0-1/1000");
    expect(res.headers.get("Cache-Control")).toBe(MEDIA_CACHE_CONTROL);
    expect(res.headers.get("Vercel-CDN-Cache-Control")).toBe("no-store");
    expect(res.headers.get("Vary")).toContain("Range");
    const command = send.mock.calls[0]?.[0] as GetObjectCommand;
    expect(command.input.Range).toBe("bytes=0-1");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([9, 9]));
  });

  it("streams a Node readable without reading it into one buffer first", async () => {
    send.mockResolvedValue({
      Body: Readable.from([Buffer.from("ab"), Buffer.from("cd")]),
      ContentType: "video/mp4",
      ContentLength: 4,
      AcceptRanges: "bytes",
    });

    const res = await GET(
      new Request("http://localhost/api/media/memobottle/1/video.mp4"),
      ctx(["memobottle", "1", "video.mp4"])
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("abcd");
  });

  it("does not cache a miss or a bad range", async () => {
    const missing = new Error("NotFound");
    missing.name = "NoSuchKey";
    send.mockRejectedValueOnce(missing);
    const missingRes = await GET(
      new Request("http://localhost/api/media/memobottle/1/poster.jpg"),
      ctx(["memobottle", "1", "poster.jpg"])
    );
    expect(missingRes.status).toBe(404);
    expect(missingRes.headers.get("Cache-Control")).toBe("no-store");

    const range = new Error("InvalidRange");
    range.name = "InvalidRange";
    send.mockRejectedValueOnce(range);
    const rangeRes = await GET(
      new Request("http://localhost/api/media/memobottle/1/video.mp4", {
        headers: { Range: "bytes=999-1000" },
      }),
      ctx(["memobottle", "1", "video.mp4"])
    );
    expect(rangeRes.status).toBe(416);
    expect(rangeRes.headers.get("Cache-Control")).toBe("no-store");
  });

  it("rejects a viewer without a session", async () => {
    authState.cookie = undefined;
    const res = await GET(
      new Request("http://localhost/api/media/memobottle/1/poster.jpg"),
      ctx(["memobottle", "1", "poster.jpg"])
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(send).not.toHaveBeenCalled();
  });

  it("describes a full object on HEAD", async () => {
    send.mockResolvedValue({
      ContentType: "image/jpeg",
      ContentLength: 40,
      ETag: '"poster"',
      AcceptRanges: "bytes",
    });
    const res = await HEAD(
      new Request("http://localhost/api/media/memobottle/1/poster.jpg"),
      ctx(["memobottle", "1", "poster.jpg"])
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(MEDIA_CACHE_CONTROL);
    expect(res.headers.get("Content-Length")).toBe("40");
    expect(await res.text()).toBe("");
  });
});
