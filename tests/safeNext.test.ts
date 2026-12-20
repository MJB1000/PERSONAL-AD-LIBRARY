import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/safeNext";

describe("safeNextPath", () => {
  it("keeps a same-origin path and its query", () => {
    expect(safeNextPath("/share-target?url=https://www.instagram.com/reel/AbCdEf123/&text=hi")).toBe(
      "/share-target?url=https://www.instagram.com/reel/AbCdEf123/&text=hi"
    );
    expect(safeNextPath("/?tab=file&section=ig")).toBe("/?tab=file&section=ig");
  });

  it("rejects protocol-relative, backslash, and off-site targets", () => {
    expect(safeNextPath("//evil.example/phish")).toBe("/");
    expect(safeNextPath("/\\evil.example")).toBe("/");
    expect(safeNextPath("https://evil.example")).toBe("/");
    expect(safeNextPath("evil.example")).toBe("/");
    expect(safeNextPath(null)).toBe("/");
    expect(safeNextPath("/ok\nSet-Cookie")).toBe("/");
  });
});
