/**
 * Vercel Cron sends `Authorization: Bearer $CRON_SECRET` when that env var
 * is set on the project. Set `CRON_SECRET` in the Vercel project
 * (Production) to a long random string. The same value is what the cron
 * invocation presents; you do not configure the header by hand.
 *
 * If `CRON_SECRET` is unset, the route accepts Vercel's cron caller only:
 * user-agent `vercel-cron/1.0` or header `x-vercel-cron: 1`. Set the env
 * var. The user-agent fallback is spoofable.
 */
export function isCronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (secret) {
    return request.headers.get("authorization") === `Bearer ${secret}`;
  }
  const header = request.headers.get("x-vercel-cron");
  if (header === "1") return true;
  const ua = request.headers.get("user-agent") ?? "";
  return /^vercel-cron\//i.test(ua);
}
