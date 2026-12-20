/**
 * Login may only continue to a same-origin path.
 * Protocol-relative URLs (`//host`) and backslash tricks stay on the home page.
 */
export function safeNextPath(from: string | null | undefined): string {
  if (!from) return "/";
  if (!from.startsWith("/")) return "/";
  if (from.startsWith("//") || from.startsWith("/\\")) return "/";
  if (from.includes("\\") || from.includes("\n") || from.includes("\r") || from.includes("\0")) {
    return "/";
  }
  return from;
}
