import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveIgShare } from "@/lib/igShareResolve";

const SHARE = "https://www.instagram.com/share/reel/AbCdEf123/?igsh=abc";

function redirect(location: string) {
  return new Response(null, { status: 302, headers: { location } });
}

describe("resolveIgShare", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("follows a redirect to a canonical post and a login next parameter", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(redirect("https://www.instagram.com/reel/AbCdEf123/?igsh=zzz"))
      .mockResolvedValueOnce(redirect("https://www.instagram.com/accounts/login/?next=%2Fp%2FDgGL8aWgFJb%2F"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(resolveIgShare(SHARE)).resolves.toEqual({
      id: "AbCdEf123",
      shortcode: "AbCdEf123",
      kind: "reel",
      url: "https://www.instagram.com/reel/AbCdEf123/",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://www.instagram.com/share/reel/AbCdEf123/");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      redirect: "manual",
      headers: { "User-Agent": "facebookexternalhit/1.1" },
    });

    await expect(resolveIgShare("https://instagram.com/share/p/Token_12/")).resolves.toMatchObject({
      id: "DgGL8aWgFJb",
      kind: "p",
      url: "https://www.instagram.com/p/DgGL8aWgFJb/",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reads a canonical link, then og:url, from the html", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          '<html><head><link rel="canonical" href="https://www.instagram.com/reel/Dfne-fahWf9/" /><meta property="og:url" content="https://example.com/nope" /></head></html>',
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response('<html><head><meta property="og:url" content="https://www.instagram.com/p/DgqPiAtkqjz/" /></head></html>', {
          status: 200,
        })
      );
    vi.stubGlobal("fetch", fetchMock);
    await expect(resolveIgShare(SHARE)).resolves.toMatchObject({
      id: "Dfne-fahWf9",
      url: "https://www.instagram.com/reel/Dfne-fahWf9/",
    });
    await expect(resolveIgShare("https://www.instagram.com/share/reel/ZZZZZZnotreal/")).resolves.toMatchObject({
      id: "DgqPiAtkqjz",
      kind: "p",
    });
  });

  it("refuses other hosts, stops on timeout, and returns null when the fetch fails", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(resolveIgShare("https://evil.example/share/reel/AbCdEf123/")).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(redirect("https://evil.example/reel/AbCdEf123/"));
    await expect(resolveIgShare(SHARE)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    });
    const pending = resolveIgShare(SHARE);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(pending).resolves.toBeNull();

    vi.useRealTimers();
    fetchMock.mockRejectedValueOnce(new Error("down"));
    await expect(resolveIgShare(SHARE)).resolves.toBeNull();
  });
});
