# Media is not in git

Posters and videos are stored in a private Cloudflare R2 bucket configured by
`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET`.
This folder is gitignored except for this file so creatives are not committed
and are not part of the deployment bundle.

Object key = path relative to `public/media`:

```
public/media/{brand}/{adId}/poster.jpg  →  {brand}/{adId}/poster.jpg
public/media/{brand}/{adId}/video.mp4   →  {brand}/{adId}/video.mp4
```

The app requests `/media/{brand}/{adId}/poster.jpg`. That URL is rewritten to
the cookie-gated route `/api/media/{brand}/{adId}/poster.jpg`, which streams
the object from R2.

Downvote in the viewer deletes these objects after 24 hours and records the
creative in the private R2 denylist `_viewer/removed-ads.json` so it is not
shown again. See `docs/ARCHITECTURE.md`.

Upload from a machine that has the local tree. Put the four R2 variables in
`.env.local` (or export them), then:

```bash
node scripts/upload-media.mjs --env-file .env.local
```
