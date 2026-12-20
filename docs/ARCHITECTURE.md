# Architecture

Ad Archive Viewer is a Next.js 15 App Router application (React 19, TypeScript, Tailwind 3) for browsing a private Meta ads swipe file. The catalog ships as JSON under `public/data/`. Creatives and mutable viewer state live in a private S3-compatible object store (Cloudflare R2). The UI is a password-gated PWA.

This document describes the code as it exists in this repository. Hosting is platform-agnostic: any Node host that can run `next start` can serve the app. `vercel.json` is an optional platform hint (function region and a daily cron) and is not required to understand the runtime.

## Folder structure

```
src/app/                  App Router pages, layout, API routes
src/app/api/              HTTP API
src/components/           Shared and legacy UI
src/components/viewer/    Live Vote / Swipe file / Brands shell
src/hooks/                Client hooks
src/lib/                  Data loaders, R2 stores, filters, auth
src/middleware.ts         Cookie gate
public/data/              Catalog JSON (ads, brands, insights, variants)
public/media/             Gitignored creatives; README only is tracked
public/icons/             PWA icons
public/manifest.webmanifest
scripts/                  upload-media, group-variants, check-insights, make-icons
tests/                    Vitest
docs/                     This documentation
```

There is no top-level `data/` directory. Loaders read `path.join(process.cwd(), "public", "data", ...)`.

## Runtime overview

```
Browser PWA
  └─ ViewerApp (/)
       ├─ GET/POST viewer APIs (cookie)
       └─ /media/*  → rewrite → /api/media/*  → R2 object stream

Next.js server
  ├─ middleware.ts          viewer_session cookie
  ├─ public/data/*.json     catalog, insights, variant groups
  └─ R2
       ├─ {brand}/{adId}/*  posters and videos
       ├─ ig/{id}/*         Instagram media
       └─ _viewer/*.json    likes, downvotes, denylist, queues, saves
```

`next.config.ts` sets `images.unoptimized: true` and a fallback rewrite from `/media/:path*` to `/api/media/:path*`. `/media/README.md` stays a static file. Cards use `<img>` / `<video>` pointed at `/media/...` so the session cookie is sent.

API routes that talk to R2 set `runtime = "nodejs"` and `dynamic = "force-dynamic"`. Several also set `preferredRegion = "syd1"` and a short `maxDuration`; those are hosting hints.

## App Router pages

| Path | File | Behaviour |
|------|------|-----------|
| `/` | `src/app/page.tsx` | Renders `ViewerApp` inside `Suspense`. Home is the Vote tab. |
| `/login` | `src/app/login/page.tsx` | Password form. `POST /api/auth/login`. `?from=` is passed through `safeNextPath`. |
| `/share-target` | `src/app/share-target/page.tsx` | PWA Web Share Target. Reads `title`, `text`, `url` and posts an Instagram link to `/api/ig/queue` with `source: "android"`. |
| `/ads/[lane]/watch` | `src/app/ads/[lane]/watch/page.tsx` | Redirect. `lane` must be `creative-swipe`. Optional `brand` query becomes `/?voteBrand=`. |
| `/ads/[lane]/[brand]` | `src/app/ads/[lane]/[brand]/page.tsx` | Redirect to `/?tab=brands&brand=`. Unknown lane or unsafe slug → 404. |
| `/ads/[lane]/[brand]/[adId]` | `src/app/ads/[lane]/[brand]/[adId]/page.tsx` | Redirect to `/?tab=brands&brand=&ad=`. |
| not found | `src/app/not-found.tsx` | Static not-found UI. |

`src/app/layout.tsx` sets the title template, `robots: noindex`, the PWA manifest, dark theme colour `#0a0a0b`, and mounts `CurationToaster`.

### Home query parameters (`ViewerApp`)

| Param | Meaning |
|-------|---------|
| `tab` | `vote` (default), `file`, `brands` |
| `voteBrand` | Optional brand chip on Vote |
| `brand` | Brands tab selection |
| `ad` | Open one ad overlay on Brands |
| `section` | Swipe file: `liked` (default), `downvoted`, `adrop`, `ig` |
| `q`, `format`, `from`, `to`, `hook`, `angle`, `offer` | Meta insight filters |
| `ig_q`, `ig_format`, `ig_hook`, `ig_angle`, `ig_offer`, `ig_collection`, `ig_brand`, `ig_product`, `ig_account`, `ig_cta`, `ig_code` | Instagram filters, mapped to `parseIgFilters` |

## Auth

### Viewer password

`VIEWER_PASSWORD` is read only on the server.

1. `src/middleware.ts` lets through `/login`, `/api/auth/*`, `/api/health`, `/api/cron/purge-downvoted`, `/api/ig-share`, `/manifest.webmanifest`, `/icons/*`, `/_next/*`, `/favicon*`, and `/robots.txt`.
2. If the password is unset: production returns HTTP 503 `"Viewer locked: set VIEWER_PASSWORD env var."`; development stays open.
3. Otherwise the `viewer_session` cookie must equal `sessionToken(password)` from `src/lib/auth.ts`: `base64url("ad-archive-viewer:v1:" + password)`.
4. A missing or invalid cookie redirects to `/login?from=<path+query>`.

Login (`POST /api/auth/login`) compares the submitted password to `VIEWER_PASSWORD` and sets an httpOnly cookie: `sameSite: "lax"`, `secure` in production, `path: "/"`, `maxAge` 30 days. Logout (`POST /api/auth/logout`) clears the cookie.

API routes call `authorizeViewer()` (`src/lib/viewerApiAuth.ts`): production without a password → 503 JSON; otherwise a missing cookie → 401 `{ error: "Unauthorized" }`. The media route repeats the same check and returns plain text.

`/data/*` and `/media/*` are inside the middleware matcher, so catalog JSON and creatives are not anonymously readable when a password is set.

### Instagram share token

`POST /api/ig-share` is public to middleware and authenticates with `IG_SHARE_TOKEN` (minimum 24 characters). The token may arrive as `Authorization: Bearer`, `x-ig-share-token`, or a `token` field. Comparison is SHA-256 + `timingSafeEqual`. After 20 failed tokens from one IP in 10 minutes the route returns 429.

### Cron / health secret

`GET /api/cron/purge-downvoted` uses `isCronAuthorized()`:

- If `CRON_SECRET` is set, require `Authorization: Bearer <CRON_SECRET>`.
- If unset, accept `x-vercel-cron: 1` or a `vercel-cron/` user-agent. That fallback is spoofable; set the secret.

`GET /api/health` is public and returns booleans. The same Bearer secret adds timings.

## API endpoints

Unless noted, viewer routes require the session cookie. Common errors: 400 validation, 401 unauthorized, 404 missing, 409 corrupt R2 JSON (file is not overwritten), 502 store failure, 503 R2 missing / viewer locked / timeout.

### Auth

| Method | Path | Auth | Request | Success |
|--------|------|------|---------|---------|
| POST | `/api/auth/login` | Public | JSON `{ password }` | `{ ok: true }` + `viewer_session`. 401 wrong password. 503 if unset. |
| POST | `/api/auth/logout` | Public | none | `{ ok: true }`, cookie cleared. |

### Health and cron

| Method | Path | Auth | Request | Success |
|--------|------|------|---------|---------|
| GET | `/api/health` | Public | optional Bearer `CRON_SECRET` | `{ ok, r2, queue }`. With the secret, also `timings: { r2Ms, queueMs, totalMs }`. 503 if unhealthy. 2s budget. Reads the liked list and counts the live vote queue. |
| GET | `/api/cron/purge-downvoted` | `CRON_SECRET` or cron fallback | none | `{ ok, deleted, deferred, items }`. Permanently removes downvotes at least 24 hours old. 45s budget. |

### Media

| Method | Path | Auth | Request | Success |
|--------|------|------|---------|---------|
| GET, HEAD | `/api/media/[...path]` | Viewer cookie (dev open if no password) | optional `Range` | Streams the R2 object. Key is the joined path (`{brand}/{adId}/poster.jpg`). 200 or 206. Cache-Control `public, max-age=31536000, immutable` on success; errors `no-store`. Rejects `.`, `..`, slashes, NUL. |

### Ads catalog and votes

| Method | Path | Auth | Request | Success |
|--------|------|------|---------|---------|
| GET | `/api/ads/queue` | Viewer | `brand` or `voteBrand`, `order` (`default`\|`longest`), `limit` (default 4, max 8), `cursor`, repeated `exclude=brand:adId` (max 300), insight filters | `{ ads, total, nextCursor, facets }`. Vote cards include `publicInsight` fields. 2s deadline. |
| GET | `/api/ads/browse` | Viewer | `brand` (required), `sort` (`recent`\|`oldest`\|`longest`\|`brand`), `window` (`14d`\|`all`, default `all`), `limit` (default 24, max 48), `cursor` | `{ ads, total, nextCursor }` of card objects. |
| GET | `/api/ads/brands` | Viewer | none | `{ brands: [{ slug, name, count, poster, ads_library_url }] }` sorted by count then name. |
| GET | `/api/ads/one` | Viewer | `brand`, `id` | `{ ad }` full ad plus public insight. |
| POST | `/api/ads/batch` | Viewer | JSON `{ keys: [{ brand_slug, ad_id }], view?: "card"\|"full" }` max 80 keys (40 if `view=full`). Insight filters may be on the URL. | `{ ads, total, facets }`. |
| GET | `/api/ads/liked` | Viewer | none | `{ liked: [{ brand_slug, ad_id, liked_at }], source }`. Variant siblings collapse to one living representative. |
| POST | `/api/ads/liked` | Viewer | JSON `{ ops: [{ action: "like"\|"unlike", brand_slug, ad_id, liked_at? }] }` max 1000 | `{ ok, liked }`. Likes expand to variant siblings. Repeat like keeps original `liked_at`. |
| POST | `/api/ads/downvote` | Viewer | JSON `{ brand_slug, ad_id, downvoted_at? }` | `{ ok, brand_slug, ad_id, already, downvoted_at }`. Records the ad and living variant siblings. Repeat keeps original timestamp. Client clocks more than 5 minutes ahead or 30 days behind are replaced with server time. |
| GET | `/api/ads/downvoted` | Viewer | `keys=1` for refs only; otherwise insight filters | `keys=1`: `{ source, items }`. Else `{ source, items, ads, total }` with cards plus `downvoted_at`. 2s deadline. |
| POST | `/api/ads/restore` | Viewer | JSON `{ brand_slug, ad_id }` | `{ ok, brand_slug, ad_id, restored }`. Restores variant siblings. |
| POST | `/api/ads/remove` | Viewer | JSON `{ brand_slug, ad_id }` | `{ ok, brand_slug, ad_id, already, media_deleted, media_error }`. Writes the denylist, deletes media for the ad and siblings, then drops them from the downvoted list. |
| GET | `/api/ads/transcript` | Viewer | `ad` | `{ ad_id, transcript }`. 404 if missing, empty, or the ad is permanently removed. List payloads never include transcript text. |
| GET | `/api/ads/adrop` | Viewer | none | `{ items, source }`. |
| POST | `/api/ads/adrop` | Viewer | JSON `{ action: "queue"\|"unqueue", ad_id, brand_slug?, note? }` | `{ items, reported }`. Note max 500 characters. |

### Instagram

| Method | Path | Auth | Request | Success |
|--------|------|------|---------|---------|
| POST | `/api/ig-share` | `IG_SHARE_TOKEN` | multipart, JSON, or form: `url`, `text`, `note`, `token`. Body max 16 KiB. GET returns 405. | `{ ok, id, status, message }` where `status` is `queued` or `updated`. Resolves Instagram share links. |
| POST | `/api/ig/queue` | Viewer | JSON `action`: `add` (`url`/`text`, `note`, `source` `paste`\|`android`), `remove` (`id`), or `note` (`id`, `note`, optional `url`) | `{ item, status, items_count }`. |
| GET | `/api/ig/saves` | Viewer | `q`, `format`, `hook`, `angle`, `offer`, `collection`, `status`, `brand`, `product`, `account`, `cta`, `code=1` | `{ items, total, facets, collections, processing }`. Transcripts stay off the list. |
| GET | `/api/ig/transcript` | Viewer | `id` | `{ id, transcript }`. Hidden or missing ids → 404. |

## Data model (`public/data/`)

### `ads.json`

A JSON array of `Ad` (`src/lib/types.ts`):

- Identity: `lane`, `brand_slug`, `page_name`, `page_id`, `ad_id`
- Copy: `headline`, `body`, `description`, `caption`, `cta`, `cta_type`
- Flight: `is_active`, `start_date`, `end_date`
- Links: `ads_library_link`, `link_url`, `display_format`
- Media paths: `posters[]` (for example `media/{brand}/{adId}/poster.jpg`), `has_video`, `videos[]`
- Optional Meta fields: `impressions_text`, `impressions_index`

Runtime-only fields joined later: `variant_group`, `variant_count`, `variants`, `running_days`, `tags`, `has_transcript`, `transcript_empty`.

`readAdsCatalog()` re-reads the file on every call outside production and caches one parse per process in production.

### `brands-seed.json`

`BrandsSeed`: `{ source, lane, note, pilot_size, brands: Brand[], ... }`.

Each `Brand` has `slug`, `name`, `priority`, `wave`, `website`, `meta_page_url`, `page_id`, `country`, `status`, `confidence`, `notes`, and optional `ads_library_url`, probe counts, `pilot_role`.

`getNavBrands()` merges seed brands with any `brand_slug` that appears only in `ads.json`. Brands with zero live ads still appear.

The public export keeps the brand registry. Internal capture journals (machine paths, personal names, liked-ad inventories) were removed from `collector_notes` and personal phrases in `notes`.

### `ad-insights.json`

```json
{
  "version": 1,
  "note": "...",
  "ads": {
    "<ad_id>": {
      "transcript": "...",
      "transcript_empty": false,
      "tags": {
        "hook": "social proof",
        "angles": ["health"],
        "offer": ["$ off"],
        "format": "video",
        "production": "ugc",
        "source": "reviewed"
      }
    }
  }
}
```

`src/lib/insights.ts` loads this file (override with `AD_INSIGHTS_PATH`). Production caches per process; development reloads on mtime. A missing or broken file becomes an empty map. `publicInsight()` returns tags plus `has_transcript` / `transcript_empty` and never the transcript text. `transcriptFor()` returns text only when `transcript_empty === false`. Search text is precomputed from brand, copy, and transcript.

Allowed tag vocabularies live in `src/lib/insightFilters.ts` (`HOOKS`, `ANGLES`, `OFFERS`, `FORMAT_FILTERS`).

### `variant-groups.json`

```json
{
  "version": 1,
  "generated_at": "ISO-8601",
  "method": "...",
  "groups": [
    {
      "id": "brand:representativeAdId",
      "brand_slug": "brand",
      "representative_id": "...",
      "members": [{ "ad_id": "...", "width": 1080, "height": 1920, "label": "9:16" }]
    }
  ]
}
```

`readVariantIndex()` caches by mtime.

## Catalog pipeline

`loadViewerSnapshot()` (`src/lib/viewerFeed.ts`):

1. Schedules an opportunistic downvote purge (`scheduleViewerPurge`, at most once per 15 seconds per process, 1.5s budget).
2. Reads catalog, removed denylist, downvoted list, liked list, and brands seed.
3. Drops permanently removed ads → `visible`.
4. Annotates variant groups, collapses each group to one representative (`splitFeed`), and drops groups with any downvoted member → `feed`.
5. Attaches `running_days` (a group uses its longest-running member).

`ads.json` is never rewritten by the viewer.

## R2 object layout

All four of `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET` are required (`src/lib/r2.ts`). The S3 client uses endpoint `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com` and region `auto`. Checksums are `WHEN_REQUIRED` because R2 rejects default AWS SDK CRC32 headers.

### Media keys

Upload (`scripts/upload-media.mjs`) stores each file at its path under `public/media`:

```
{brand_slug}/{ad_id}/poster.jpg
{brand_slug}/{ad_id}/video.mp4
{brand_slug}/{ad_id}/video_1.mp4
```

The site URL `/media/{brand}/{adId}/poster.jpg` maps to that key. Permanent remove lists `{brand}/{adId}/` and deletes those keys.

Instagram media keys accepted by the viewer:

```
ig/{id}/poster.jpg
ig/{id}/video-{n}.mp4
ig/{id}/image-{n}.jpg
```

### `_viewer/*.json` state

| Key | Writer | Schema |
|-----|--------|--------|
| `_viewer/liked.json` | Viewer | `{ version: 1, note, liked: [{ brand_slug, ad_id, liked_at }] }` |
| `_viewer/liked.backup.json` | Viewer | Same body; used if the primary is corrupt |
| `_viewer/downvoted.json` | Viewer | `{ version: 1, note, downvoted: [{ brand_slug, ad_id, downvoted_at }] }` |
| `_viewer/downvoted.backup.json` | Viewer | Same body |
| `_viewer/removed-ads.json` | Viewer | `{ version: 1, note, removed: [{ brand_slug, ad_id, removed_at }] }` |
| `_viewer/adrop-queue.json` | Viewer | `{ version: 1, note, items: [{ ad_id, brand, brand_name, note, queued_at, status: "queued"\|"sent", sent_at? }] }` |
| `_viewer/ig-queue.json` | Viewer | `{ version: 1, note, items: [{ id, url, kind, note, shared_at, source }], hidden: string[] }` |
| `_viewer/ig-saves.json` | External processor (read-only here) | `{ updated_at?, items: { [id]: IgSaveRecord } }` |

Liked, downvoted, adrop, and IG queue stores use ETag conditional writes (`If-Match` / `If-None-Match`) and retry on conflict. A corrupt primary is not overwritten.

If R2 is not configured, the catalog still loads. Mutating vote/IG routes and media return 503.

## Vote, downvote, and purge

1. Vote hides a creative immediately. Undo lasts 5 seconds (`UNDO_MS`).
2. After the grace window, tab hide, or the next vote, the client `POST`s `/api/ads/downvote`. Offline work sits in `localStorage` `ad-archive-vote-outbox`.
3. Downvoted ads leave Vote and Brands and appear on Swipe file → Downvoted with a countdown.
4. After 24 hours (`DOWNVOTE_GRACE_MS`) purge adds the pair to `_viewer/removed-ads.json`, deletes media, and drops the downvoted row. Invalid timestamps are never deleted.
5. Purge runs from the daily cron (`vercel.json` schedules `0 3 * * *` when that file is used) and opportunistically after viewer responses.

Likes sync through `_viewer/liked.json`. The phone caches likes in `localStorage` (`ad-archive-votes` is legacy; the live path uses the like client outbox `ad-archive-like-outbox`). The first successful load can union device likes into the server file.

## Variant grouping

Offline: `scripts/group-variants.ts` (`npm run group-variants`) logs into a running viewer (`--base` or `VIEWER_BASE_URL`, default `http://127.0.0.1:3000`; `--password` or `VIEWER_PASSWORD`), fetches posters and videos through `/api/media`, and writes `public/data/variant-groups.json`.

Merge rules (`src/lib/variantGroups.ts`):

- Same brand
- Start dates within 72 hours
- Poster dHash complete-linkage distance ≤ 10, or identical video bytes (`videoKey`)
- Known video durations within 1 second
- Copy may differ
- A missing poster hash does not merge on the picture

Runtime: one card per group; likes, downvotes, restores, and removes expand to siblings; lists collapse siblings to one living representative.

## Search and filtering

Meta ads (`src/lib/insightFilters.ts`):

- `q` is folded (case and diacritics) and split into tokens; quotes are stripped. Search covers brand, copy, and transcript.
- `format`: `image`, `video`, `ugc`, `produced`
- `from` / `to`: `YYYY-MM-DD`
- `hook`, `angle`, `offer`: comma-separated allowed vocabulary
- Facets are counted with the current filter except the facet’s own field

Vote queue (`buildVoteQueue`):

- Excludes liked keys (and variant covers) plus client `exclude` keys
- Default order: newest brand in the catalog, then newer `start_date`, then `ad_id`
- `order=longest`: longest running first
- Optional brand chip and insight predicate
- Cursor is `start|adId` or `L|days|adId`

Brand browse (`browseAds`): sort `recent` / `oldest` / `longest` / `brand`, window `14d` / `all`. Card payloads omit `body` until the ad is opened.

Instagram (`parseIgFilters` + `mergeIg`): queue items plus processed saves, minus hidden ids. Filters cover text, format, tags, collection, status, brand, product, account type, CTA, and promo-code presence.

## Insights and transcripts

- Cards receive tags and transcript flags only.
- Meta transcript: `GET /api/ads/transcript?ad=`
- Instagram transcript: `GET /api/ig/transcript?id=`
- `npm run check-insights` reports ad ids missing from insights and stale insight ids. It always exits 0.

## Scripts

| Script | Command | Role |
|--------|---------|------|
| `scripts/upload-media.mjs` | `npm run upload-media` | Upload `public/media` to R2. Skips same-size objects, 4-way concurrency, multipart over 5 MB, default 9 GiB projected-size cap (`--max-gb`). |
| `scripts/group-variants.ts` | `npm run group-variants` | Rebuild variant groups from live media. |
| `scripts/check-insights.mjs` | `npm run check-insights` | Catalog vs insights drift report. |
| `scripts/make-icons.mjs` | manual | Write PWA PNGs into `public/icons/`. |

## Client storage

| Key | Store | Role |
|-----|-------|------|
| `ad-archive-like-outbox` | localStorage | Pending like/unlike ops |
| `ad-archive-vote-outbox` | localStorage | Pending downvote / restore / remove |
| `ad-archive-device-downvotes` | localStorage | Device copy if the server list is missing |
| `ad-archive-mute` | localStorage | Mute preference (`"0"` = unmuted; default muted) |
| `ad-archive-vote-filters-open` | localStorage | Vote filter panel |
| `ad-archive-swipe-sort` | localStorage | Liked grid sort |
| `ad-archive-brand-sort`, `ad-archive-brand-window` | localStorage | Brand grid sort and window |
| `ad-archive-pending-removals` | sessionStorage | In-flight 5s undo jobs |

## Tests

Vitest (`vitest.config.ts`) runs `tests/**/*.test.ts(x)` with `tests/setup.ts`, which sets fake R2 credentials and clears `VIEWER_PASSWORD`. Coverage includes middleware, media, vote/remove/restore, likes, variants, insights, Instagram, AD DROP, health, and cron auth. Tests use `VIEWER_PASSWORD=test-password` when they need a session.

## Environment

See `.env.example`. Application variables:

- `VIEWER_PASSWORD`
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
- `CRON_SECRET`
- `IG_SHARE_TOKEN`
- `AD_INSIGHTS_PATH` (optional)
- `VIEWER_BASE_URL` (optional, grouping script)
- `NODE_ENV` (framework)

## Local commands

```bash
cp .env.example .env.local
npm install
npm run dev
npm run typecheck
npm run lint
npm test
npm run build
npm start
```
