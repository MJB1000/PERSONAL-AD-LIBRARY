export const SESSION_COOKIE = "viewer_session";

/** HMAC-free simple token: base64(password + salt marker). Server-only compare. */
export function sessionToken(password: string): string {
  // Stable opaque cookie value derived from password; never send password itself.
  const payload = `ad-archive-viewer:v1:${password}`;
  return Buffer.from(payload, "utf8").toString("base64url");
}

export function isValidSession(
  cookieValue: string | undefined,
  password: string
): boolean {
  if (!cookieValue || !password) return false;
  return cookieValue === sessionToken(password);
}
