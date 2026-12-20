# Build notes — Ad Archive Viewer

## Scaffold

- Hand-rolled Next.js 15 App Router + TS + Tailwind 3 (not `create-next-app`) so seed data and routes land in one shot.
- Seed catalog lives in `public/data/`. Creatives are uploaded separately to R2.
- Ads in the catalog come from public Meta Ad Library captures.

## Auth

- Middleware cookie gate; password only read from `process.env.VIEWER_PASSWORD` on the server (API route + middleware).
- Session cookie value is a base64url encoding of a server-side marker+password string — adequate for a private viewer, not a multi-tenant auth system. Upgrade to signed/JWT cookies if threat model expands.
- Matcher also covers `/media` and `/data` so posters aren’t anonymously fetchable without the cookie.
- Production without `VIEWER_PASSWORD` → HTTP 503. Dev without it → open (so `next build` / local peek still work).

## Static generation

- Brand and ad detail routes redirect into the client shell. They do not statically generate ad pages.
- `params` typed as `Promise<...>` for Next 15.

## Media / video

- Creatives are not in git or the deployment bundle. `public/media/**` is gitignored except `public/media/README.md`.
- `scripts/upload-media.mjs` uploads that tree to a private Cloudflare R2 bucket. Object key = path relative to `public/media`.
- `/media/:path*` rewrites to `/api/media/:path*`, which checks the viewer cookie and streams the R2 object (Range included for video).
- `next.config.ts` sets `images.unoptimized: true`. Cards use `<img>` / `<video>` pointed at `/media/...` so the cookie is sent.

## Brands

- Navigation includes every brand in `brands-seed.json`, plus any slug that appears only in `ads.json`.
- Brands with zero ads render as awaiting capture.

## Verify

```bash
cp .env.example .env.local
npm install
npm run typecheck
npm run lint
npm test
npm run build
```

## Caveats

- Password comparison is constant-time only by accident of string equality length; fine for a share-password gate, not for high-assurance auth.
- Cookie is not rotated on password change until clients re-login (old cookie becomes invalid automatically because token is derived from password).
- Brand page for unknown slugs with no ads → 404.
