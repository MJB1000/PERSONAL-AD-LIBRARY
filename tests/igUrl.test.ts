import { describe, expect, it } from "vitest";
import { embedUrl, parseIgUrl } from "@/lib/igUrl";

describe("parseIgUrl", () => {
  it("canonicalises a reel and drops tracking params", () => {
    expect(parseIgUrl("https://www.instagram.com/reel/AbCdEf123/?igsh=abc")).toEqual({
      id: "AbCdEf123",
      shortcode: "AbCdEf123",
      kind: "reel",
      url: "https://www.instagram.com/reel/AbCdEf123/",
    });
  });

  it("accepts a username prefix, /reels/, /tv/, and the mobile host", () => {
    expect(parseIgUrl("https://www.instagram.com/user.name/p/AbCdEf123/")).toMatchObject({
      id: "AbCdEf123",
      kind: "p",
      url: "https://www.instagram.com/p/AbCdEf123/",
    });
    expect(parseIgUrl("https://instagram.com/reels/AbCdEf123")).toMatchObject({
      kind: "reel",
      url: "https://www.instagram.com/reel/AbCdEf123/",
    });
    expect(parseIgUrl("https://m.instagram.com/tv/AbCdEf123/")).toMatchObject({
      kind: "tv",
      url: "https://www.instagram.com/tv/AbCdEf123/",
    });
  });

  it("parses share links with and without a kind", () => {
    expect(parseIgUrl("https://www.instagram.com/share/reels/AbCdEf123/?igsh=1")).toEqual({
      id: "share-AbCdEf123",
      shortcode: null,
      kind: "share",
      url: "https://www.instagram.com/share/reel/AbCdEf123/",
    });
    expect(parseIgUrl("https://instagram.com/share/Token_12/")).toEqual({
      id: "share-Token_12",
      shortcode: null,
      kind: "share",
      url: "https://www.instagram.com/share/p/Token_12/",
    });
  });

  it("finds the first post URL in surrounding text and ignores host case", () => {
    expect(
      parseIgUrl("Check out this reel https://WWW.INSTAGRAM.COM/REEL/AbCdEf123/?igsh=zzz thanks")
    ).toMatchObject({
      id: "AbCdEf123",
      kind: "reel",
      url: "https://www.instagram.com/reel/AbCdEf123/",
    });
  });

  it("strips every query and fragment, including login redirects", () => {
    expect(parseIgUrl("https://www.instagram.com/reel/DgX8fxSR4su/?igsh=MTIzNDU2&utm_source=qr")).toEqual({
      id: "DgX8fxSR4su",
      shortcode: "DgX8fxSR4su",
      kind: "reel",
      url: "https://www.instagram.com/reel/DgX8fxSR4su/",
    });
    expect(parseIgUrl("https://instagram.com/reels/DgX8fxSR4su?igsh=abc")).toMatchObject({
      kind: "reel",
      url: "https://www.instagram.com/reel/DgX8fxSR4su/",
    });
    expect(parseIgUrl("https://www.instagram.com/someuser/p/DgGL8aWgFJb/?img_index=2")).toEqual({
      id: "DgGL8aWgFJb",
      shortcode: "DgGL8aWgFJb",
      kind: "p",
      url: "https://www.instagram.com/p/DgGL8aWgFJb/",
    });
    expect(parseIgUrl("Check this out https://www.instagram.com/reel/Dfne-fahWf9/?igsh=x thanks")).toMatchObject({
      id: "Dfne-fahWf9",
      kind: "reel",
      url: "https://www.instagram.com/reel/Dfne-fahWf9/",
    });
    expect(parseIgUrl("https://www.instagram.com/accounts/login/?next=%2Freel%2FDgX8fxSR4su%2F")).toEqual({
      id: "DgX8fxSR4su",
      shortcode: "DgX8fxSR4su",
      kind: "reel",
      url: "https://www.instagram.com/reel/DgX8fxSR4su/",
    });
    expect(parseIgUrl("https://www.instagram.com/reel/AbCdEf123/#watch")).toMatchObject({
      url: "https://www.instagram.com/reel/AbCdEf123/",
    });
  });

  it("rejects stories, profiles, and other sites", () => {
    expect(parseIgUrl("https://www.instagram.com/stories/user/1234567890/")).toBeNull();
    expect(parseIgUrl("https://www.instagram.com/someuser/")).toBeNull();
    expect(parseIgUrl("https://example.com/reel/AbCdEf123/")).toBeNull();
    expect(parseIgUrl("no link here")).toBeNull();
  });

  it("builds a captioned embed only once a shortcode is known", () => {
    const reel = parseIgUrl("https://www.instagram.com/reel/AbCdEf123/")!;
    expect(embedUrl(reel)).toBe("https://www.instagram.com/reel/AbCdEf123/embed/captioned/");
    const share = parseIgUrl("https://www.instagram.com/share/reel/AbCdEf123/")!;
    expect(embedUrl(share)).toBeNull();
  });
});
