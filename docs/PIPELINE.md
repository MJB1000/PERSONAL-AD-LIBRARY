# Data & media pipeline

This document describes how ads and Instagram saves get into Personal Ad Library:
capture, filtering, de-duplication, media storage, local transcription, tagging,
variant grouping and the AD DROP handoff. Everything except the two Apify scrapers
runs locally and free: no paid AI APIs, no hosted inference.

All scripts live in [`pipeline/`](../pipeline/). Machine-specific locations and every
credential come from environment variables (see [`pipeline/.env.example`](../pipeline/.env.example)
and `pipeline/paths.py`).

## Contents

1. [Overview](#overview)
2. [Setup](#setup)
3. [Paths and configuration](#paths-and-configuration)
4. [Meta Ad Library capture](#meta-ad-library-capture)
5. [Brand configuration and exclusion rules](#brand-configuration-and-exclusion-rules)
6. [Selection: 7-day window, English only, de-duplication, ranking](#selection)
7. [Media upload to object storage](#media-upload-to-object-storage)
8. [Merging into the catalog](#merging-into-the-catalog)
9. [Transcripts, tags and insights](#transcripts-tags-and-insights)
10. [Variant grouping](#variant-grouping)
11. [Instagram saves](#instagram-saves)
12. [AD DROP handoff](#ad-drop-handoff)
13. [Cost and storage guardrails](#cost-and-storage-guardrails)
14. [Script reference](#script-reference)
15. [Legacy selectors](#legacy-selectors)

## Overview

```
                 ┌────────────────────────────┐
 Meta Ad Library │ Apify: curious_coder/      │  raw/*.json  (dataset pages)
  (brand pages)  │ facebook-ads-library-      ├──────────────┐
                 │ scraper                    │              │
                 └────────────────────────────┘              v
                                              select_window.py  ── English filter (langfilter.py)
                                              7-day start window, impressions rank,
                                              dedupe (text / bytes / poster dHash), top N per brand
                                                             │
                         ads-viewer-shape.json + upload-allowlist.json + media/
                                                             │
              ┌──────────────────────────────┬───────────────┴───────────────┐
              v                              v                               v
   upload_media.py (ONLY_BRAND +     transcribe_new.py (faster-whisper)   make_repo.py
   ONLY_ADS, size guard) ──► bucket  tag_ads.py (rules + review)          merged-for-repo/
   {brand}/{ad_id}/...               build_insights.py ──► ad-insights.json  ads.json, brands-seed.json
                                                                              │
                                                                              v
                                                              commit to repo ──► deploy ──► group-variants

 Instagram: viewer queues shares in _viewer/ig-queue.json
   process_ig_queue.py prepare ──► Apify: apify/instagram-scraper ──► finish
   finish: download media ──► upload ig/<id>/... ──► transcribe ──► ig_extract.py (OCR, brand, tags)
           ──► merge into _viewer/ig-saves.json
```

The viewer itself (Next.js) reads the catalog from the repository
(`public/data/ads.json`, `brands-seed.json`, `ad-insights.json`, `variant-groups.json`)
and media plus user state from the bucket. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Setup

Requirements: Python 3.10+, `ffmpeg`/`ffprobe` and `curl` on `PATH`.

```bash
python3 -m venv pipeline/.venv
pipeline/.venv/bin/pip install -r pipeline/requirements.txt
cp pipeline/.env.example .env      # then fill in; never commit .env
```

The selectors need `lingua-language-detector` and `pillow`. If they are missing from the
interpreter you used, the scripts re-exec themselves with `pipeline/.venv/bin/python`
when that virtualenv exists.

Models are downloaded once on first use and cached locally: faster-whisper `small.en`
(Hugging Face cache) and the RapidOCR ONNX models. After that, transcription and OCR
work offline.

## Paths and configuration

| Variable | Default | Used for |
|---|---|---|
| `AD_ARCHIVE_REPO` | parent of `pipeline/` | repository root |
| `AD_ARCHIVE_ROOT` | `<repo>/work` | working root (git-ignore `work/`) |
| `SNAPSHOTS_DIR` | `<AD_ARCHIVE_ROOT>/snapshots` | one folder per capture |
| `INSIGHTS_DIR` | `<AD_ARCHIVE_ROOT>/insights` | `transcripts.json`, `tags.json`, `tag-overrides.json` masters |
| `IG_STATE_DIR` | `<AD_ARCHIVE_ROOT>/ig-saves` | Instagram saves state, media and run folders |
| `VIEWER_DATA_DIR` | `<repo>/public/data` | catalog JSON files |
| `VIEWER_MEDIA_DIR` | `<repo>/public/media` | local media tree for duplicate checks and uploads |
| `BRANDS_SEED_MASTER` | `<AD_ARCHIVE_ROOT>/brands-seed.json` | optional local seed master updated by `make_repo.py` |
| `AD_ARCHIVE_TZ` | `Australia/Melbourne` | timezone for start-date windows |
| `VIEWER_BASE_URL` | `http://localhost:3000` | links in AD DROP payloads |

A `.env` file in the repository root or in `pipeline/` is loaded automatically;
variables already set in the environment win.

## Meta Ad Library capture

**Actor:** `curious_coder/facebook-ads-library-scraper` (about $0.75 per 1,000 ads plus a
tiny start fee). All approved brand Page URLs go into ONE batched run, except one brand
(Jones Road) whose Page URL returns no ads and is captured with a separate keyword search
that is afterwards filtered to its page id. `scrapeAdDetails` stays off (it costs extra per ad).
The fallback actor `apify/facebook-ads-scraper` is about 6.7x the price and has a different
output shape; it is only a fallback.

A capture lives in a **snapshot folder**, e.g. `$SNAPSHOTS_DIR/capture-YYYY-MM-DD`:

```
SNAP/
  backups/viewer-ads.before.json          catalog (ads.json) at the start of the run
  backups/viewer-brands-seed.before.json  brands-seed.json at the start of the run
  viewer-state/removed-ads.json           from the bucket (_viewer/removed-ads.json)
  viewer-state/downvoted.json             from the bucket (_viewer/downvoted.json)
  brands.json                             approved brands for this run (make_input.py)
  actor-call.json                         prepared main actor input + charge cap
  actor-call-jones-road.json              prepared keyword actor input + charge cap
  raw/*.json, raw-jr/*.json               dataset pages: lists, or {"items":[...],"offset":N}
  new/                                    separate new-brands lane (see below)
  media/{brand}/{ad_id}/poster.jpg|video.mp4
  ads-viewer-shape.json, upload-allowlist.json, _media_stats.json
  merged-for-repo/                        files ready to commit
```

Steps:

1. **Prepare the snapshot.** Copy the current `ads.json` and `brands-seed.json` into
   `SNAP/backups/`, and download viewer state:
   `python3 pipeline/r2_store.py viewer-state SNAP/viewer-state`.
   If catalog media is not already on disk, fill the local media tree so duplicate
   checks can compare against it: `python3 pipeline/media_sync.py`.
2. **Build inputs.** `python3 pipeline/make_input.py SNAP --limit-per-source 80 --period last7d`
   writes `brands.json`, `actor-call.json` (sort `most_recent`, period `last7d`) and
   `actor-call-jones-road.json`, and prints the worst-case cost.
3. **Run the actor(s).** Either
   `python3 pipeline/apify_run.py SNAP/actor-call.json --out SNAP/raw` and
   `python3 pipeline/apify_run.py SNAP/actor-call-jones-road.json --out SNAP/raw-jr`,
   or run them from the Apify console/API and save the dataset pages into `raw/` and `raw-jr/`.
4. **New-brands lane** (a separate, cheaper call for brands captured by keyword/domain):
   `python3 pipeline/make_input_new.py SNAP/new`, run `SNAP/new/actor-call-new.json` into
   `SNAP/new/raw-new/`, then `python3 pipeline/prep_new_brands.py SNAP/new`.
   Page-URL items are kept as-is; keyword items are kept only when the ad's link host matches
   one of the brand's domains (or the advertiser page was learned from a domain-matched ad).
5. **Select.** See the next sections.
6. **Upload media, transcribe, tag, merge, commit, deploy, group variants.**

### New-brands lane

`new_brands_config.json` lists brands captured in their own actor call
(`limitPerSource` 30, `most_recent`, `last7d`), some by Page URL (`mode: page`) and some by
keyword-by-domain Ad Library URL (`mode: keyword`). After selection with `--top 3`,
`combine_new.py SNAP` merges the new-brands selection into the main snapshot before upload
and merge. To add a brand later, append an entry (`mode`, `domains`, `url`, optional
`extra_urls`) **and** a seed entry in `brands-seed.json`. Only add brands the owner names.

## Brand configuration and exclusion rules

- `brands-seed.json` (viewer data) is the master brand list.
- `make_input.py` builds the main run from the seed minus:
  - brands handled by the new-brands lane,
  - food, snack and FMCG brands (`EXCLUDED_SLUGS`), except the few explicitly allowed ones,
  - brands the owner removed (`REMOVED_BY_OWNER` and `capture_config.json` → `excluded_brand_slugs`):
    never re-add them,
  - brands the owner rejected (`REJECTED_NAMES`).
- `make_input_new.py` skips any slug in `new_brands_config.json` → `removed_brands` or
  `capture_config.json` → `excluded_brand_slugs`.
- `ig_extract.py` → `REMOVED_BRANDS` keeps removed brands out of the Instagram brand lexicon.
- Similar brand names are easy to confuse (for example a fashion label vs a similarly
  spelled outdoor brand); match on page id and domain, not on name alone.
- Only add brands the owner explicitly names.

## Selection

```bash
pipeline/.venv/bin/python pipeline/select_window.py SNAP --window-days 7 --top 5
pipeline/.venv/bin/python pipeline/select_window.py SNAP/new --window-days 7 --top 3 --limit-per-source 30
python3 pipeline/combine_new.py SNAP        # only if the new-brands lane ran
```

Rules, in order:

1. **7-day rolling start window.** Keep ads whose START date, in `AD_ARCHIVE_TZ`, is on or
   after `asof − 7 days` (inclusive). The actor's `period` filter is by delivery, so old but
   still-running ads come back and are dropped here. Override the date with `--asof`.
2. **Known ids.** Skip ids already in the catalog, in `removed-ads.json` or in `downvoted.json`.
3. **English only** (`langfilter.py`, lingua-language-detector, before any media download).
   Main copy = body + headline + description (CTA and caption ignored; URLs, hashtags and
   `{{placeholders}}` stripped). An ad is dropped only when the top language is not English
   with confidence ≥ 0.50, the copy has ≥ 25 letters, and English function words are < 10% of
   words. Empty or short/uncertain copy is kept. Dropped ads are listed per brand in
   `_media_stats.json` → `non_english`.
4. **Ranking.** Rank by highest impressions (`impressions_with_index`: band index, then the
   midpoint of the impressions text range). If a brand's ads lack comparable impression data,
   fall back to the actor's `most_recent` order and note it in `_media_stats.json`.
5. **De-duplication** against the catalog and already-picked ads of the same brand, one per group:
   - same normalised headline/body (dynamic-creative `{{...}}` placeholders and very short copy ignored),
   - identical poster or video bytes (SHA-1),
   - poster dHash within a Hamming distance of 6 (size/crop variants).
6. **Top N per brand.** Add the top 5 remaining ads per main brand (top 3 for new-brands).
7. **Truncation check.** Brands whose `most_recent` slice filled the per-source limit before
   reaching 7 days back are listed as `truncated_before_window`; raise their limit next run only
   if the run stays within the cost cap.

Media download retries Meta CDN URLs on the generic `scontent.xx.fbcdn.net` /
`video.xx.fbcdn.net` hosts when a regional host does not resolve. Ads without a downloadable
poster are dropped.

Outputs: `ads-viewer-shape.json` (viewer records), `ads-final.json`, `ads-normalized.json`
(eligible before top-N), `upload-allowlist.json` (list of `brand/ad_id`), `_media_stats.json`
(per-brand counters, rank notes, duplicates, failures), `media/`, and copies of new media into
`VIEWER_MEDIA_DIR`.

Viewer record fields: `lane, brand_slug, page_name, page_id, ad_id, headline, body, description,
caption, cta, cta_type, is_active, start_date, end_date, ads_library_link, link_url,
display_format, posters, has_video, videos, impressions_text, impressions_index`.
Media paths are relative (`media/{brand}/{ad_id}/poster.jpg`).

## Media upload to object storage

Media lives in Cloudflare R2 or any S3-compatible bucket under `{brand_slug}/{ad_id}/poster.jpg|video.mp4`
(Instagram media under `ig/<id>/`). `upload_media.py` replaces the old Node upload script and
keeps its safety rules:

```bash
# plan every brand first (nothing is written)
for b in $(python3 -c "import json;print(' '.join(sorted({k.split('/')[0] for k in json.load(open('SNAP/upload-allowlist.json'))})))"); do
  python3 pipeline/upload_media.py plan --brand "$b" --allowlist SNAP/upload-allowlist.json
done
# then upload the same way
for b in ...; do python3 pipeline/upload_media.py upload --brand "$b" --allowlist SNAP/upload-allowlist.json; done
python3 pipeline/upload_media.py verify-new --allowlist SNAP/upload-allowlist.json
```

- **`ONLY_BRAND` and `ONLY_ADS` are always required.** The script refuses to run without both
  (`--brand` / `ONLY_BRAND`, `--allowlist` / `ONLY_ADS`). Never do a full upload: it could
  restore media that was deliberately purged for removed or downvoted ads.
- Only files missing from the bucket or with a different size are uploaded.
- **Size guard:** if the projected bucket size exceeds `R2_LIMIT` (default 6 GB, under the
  10 GB free tier) the run aborts with exit code 2. Unknown file extensions abort with exit code 3.
- `verify-new` is read-only and reports allowlisted ads whose poster is missing in the bucket.

## Merging into the catalog

```bash
python3 pipeline/make_repo.py SNAP --main <main sha> --ads-blob <ads.json blob sha> --seed-blob <brands-seed.json blob sha> \
  --r2-before <bytes> --r2-after <bytes> --apify-note "..."
```

- Base = `SNAP/backups/*.before.json`, which must be byte-identical to the files on `main`;
  the git blob SHAs are checked (skip with `--no-blob-check` when you copied them straight
  from the checkout and will commit yourself).
- Checks: new ids are unique, not already in the catalog, not removed/downvoted, every new ad
  has a poster, and every brand is in the seed.
- Writes `SNAP/merged-for-repo/ads.json` (base + new ads appended), `brands-seed.json`
  (existing entries unchanged, plus a `pilot_add_<date>` marker and a `collector_notes` entry),
  `SNAP/README.md` (publish checklist) and `SNAP/summary.json`.
- `--add-brands file.json` appends new seed entries; `--viewer-data DIR` also copies the merged
  files into a local checkout.

Publish: copy the merged files over `public/data/ads.json` and `public/data/brands-seed.json`,
run the repository checks, commit, deploy, then run variant grouping (below).

## Transcripts, tags and insights

All local and free.

**Transcripts** — `transcribe_new.py`, faster-whisper `small.en`, int8, CPU:

```bash
python3 pipeline/transcribe_new.py --ads SNAP/merged-for-repo/ads.json --out "$INSIGHTS_DIR/transcripts.json" --workers 4
```

- Skips ids already in the output, so each pull only transcribes new video ads.
- ffmpeg extracts 16 kHz mono WAV first; the WAV is read with numpy + wave.
- Voice-activity detection first; if nothing is found, a retry without VAD and with stricter
  segment filters (music beds can hide speech from VAD). Hallucinated stock phrases and
  repeated loops are removed.
- Silent / music-only ads are stored with `text: ""` and `empty: true`.
- Media is looked up under the media roots, otherwise fetched read-only from the bucket
  (`--no-r2` disables that).

**Tags** — `tag_ads.py`, rule-based regex lexicons, optionally corrected by a human or agent review:

```bash
python3 pipeline/tag_ads.py --ads SNAP/merged-for-repo/ads.json --transcripts "$INSIGHTS_DIR/transcripts.json" \
  --out "$INSIGHTS_DIR/tags.json" --overrides "$INSIGHTS_DIR/tag-overrides.json" --only-new \
  --review-out SNAP/tag-review.txt
```

Schema per ad id:

```json
{"hook": "demo", "angles": ["durability"], "offer": ["% off"], "format": "video",
 "production": "ugc", "source": "rules", "v": 1}
```

| Field | Values |
|---|---|
| `hook` | problem/solution, demo, testimonial/UGC, before-after, unboxing, founder story, humour, social proof, comparison, listicle, lifestyle, other |
| `angles` (1–2) | gifting, durability, convenience, price/value, quality, identity/tribe, health, aesthetics, comfort, performance, sustainability |
| `offer` | none, % off, $ off, free shipping, free gift, bundle, BOGO, sale/limited time |
| `production` | ugc / produced (video only; null for images) |
| `source` | rules / reviewed |

`--review-out` writes a compact block per ad (brand, copy excerpt, transcript excerpt, proposed
tags). A reviewer writes corrections into `tag-overrides.json`
(`{ad_id: {hook?, angles?, offer?, production?}}`; an empty `{}` marks "reviewed, rules kept"),
then the same command is re-run to apply them (`source: "reviewed"`). The review matters most
for hook and angle.

**Insights file** — `build_insights.py` builds the viewer file `ad-insights.json`:

```bash
python3 pipeline/build_insights.py --ads SNAP/merged-for-repo/ads.json --base <VIEWER_DATA_DIR>/ad-insights.json \
  --out SNAP/merged-for-repo/ad-insights.json
```

Keyed by ad id, deterministic output, ids no longer in the catalog are dropped. Entry:
`{"transcript": str, "transcript_empty": bool|null, "tags": {...}|null}`.

## Variant grouping

After the new catalog is deployed, the viewer's variant-grouping script
(`npm run group-variants -- --base "$VIEWER_BASE_URL" --password "$VIEWER_PASSWORD"`)
groups near-duplicate creatives (same brand, similar copy or poster) into
`public/data/variant-groups.json`. It reads media through the live media route, so it must run
after the deploy that contains the new ads. Commit the result and deploy again.

## Instagram saves

The owner shares Instagram posts/reels to the viewer (share target, paste box or a share
shortcut calling the share endpoint with `IG_SHARE_TOKEN`). The viewer only queues them in
`_viewer/ig-queue.json`. The pipeline does the heavy lifting.

Bucket objects:

| Key | Writer |
|---|---|
| `_viewer/ig-queue.json` | viewer only (read-only for the pipeline) |
| `_viewer/ig-saves.json` | pipeline only (conditional write) |
| `ig/<id>/poster.jpg`, `ig/<id>/video-N.mp4`, `ig/<id>/image-N.jpg` | pipeline |
| `_viewer/liked.json`, `_viewer/adrop-queue.json` | viewer (never written by the IG pipeline) |

Local state in `IG_STATE_DIR`: `saves-master.json`, `imports-pending.json`,
optional `ig-overrides.json`, `media/ig/<id>/`, `runs/<stamp>/`.

**Actor:** `apify/instagram-scraper` (`directUrls`, `resultsType: posts`, `resultsLimit: 1`),
about $0.0023–0.0027 per post. No Instagram login is used; only public post URLs are sent.

```bash
python3 pipeline/process_ig_queue.py prepare            # plan; prints NOTHING TO DO when idle
python3 pipeline/apify_run.py "$IG_STATE_DIR/runs/<stamp>/apify-input.json" \
  --actor apify/instagram-scraper --out "$IG_STATE_DIR/runs/<stamp>" --name apify-items
python3 pipeline/process_ig_queue.py finish --run "$IG_STATE_DIR/runs/<stamp>" \
  --items "$IG_STATE_DIR/runs/<stamp>/apify-items.json"
python3 pipeline/process_ig_queue.py status
```

- **prepare** reads the queue, saves and pending imports, resolves `instagram.com/share/...`
  links through public redirects, skips hidden/processed posts, de-duplicates posts queued
  twice, checks the bucket size against `R2_IG_STOP_BYTES` (default 5.5 GB; prints `STOP:` and
  exits 3 when reached), and writes `pending.json`, `apify-input.json` and `plan.json` with a
  suggested `maxTotalChargeUsd`. When nothing is new it runs a bounded extraction backfill.
- **finish** downloads media (Instagram CDN links expire within days), converts images to JPEG,
  muxes separate audio tracks, uploads to `ig/<id>/`, transcribes videos with
  `transcribe_new.py`, runs `ig_extract.py`, falls back to rule tags, and merges records into
  `_viewer/ig-saves.json` with an ETag-conditional write (retries on conflict). Failed posts are
  retried on later runs up to 3 attempts. `--no-upload` does everything locally and writes a preview.
- **Extraction** (`ig_extract.py`, local): RapidOCR reads about 6 sampled frames per video,
  OpenCV's Haar cascade checks for faces (talking head), and the brand is scored from owner,
  co-authors, tagged accounts, @mentions, hashtags, paid-partnership labels, sponsor phrases,
  links and names in caption/voice/on-screen text against `ig_brand_lexicon.json`
  (rebuild with `python3 pipeline/ig_extract.py --build-lexicon`). Regex rules find products,
  discount codes, CTAs, links and offer text; tags use the `tag_ads.py` vocabulary. Fields are
  evidence-only. Manual fixes go in `IG_STATE_DIR/ig-overrides.json`.
  Backfill: `python3 pipeline/process_ig_queue.py backfill [--force] [--ids a,b]`.
- **Collection import:** `python3 pipeline/import_ig_collection.py --export <zip|dir|json> --collection "<name>" [--dry-run|--list]`
  queues one saved collection from an Instagram "Download your information" export (JSON) into
  `imports-pending.json`; the next prepare/finish processes it.

## AD DROP handoff

"Send to AD DROP" in the viewer queues ads in `_viewer/adrop-queue.json`.

```bash
python3 pipeline/adrop_handoff.py                 # JSON payloads for status "queued"
python3 pipeline/adrop_handoff.py --all           # include sent items
python3 pipeline/adrop_handoff.py --out FILE
python3 pipeline/adrop_handoff.py --mark-sent ID[,ID]   # status "sent" + sent_at, conditional write
```

Each payload has brand, headline, copy, description, CTA, landing page, format, start date,
transcript, tags, note, the Meta Ad Library link, the viewer link and media URLs
(built from `VIEWER_BASE_URL`; media needs the viewer login). `--mark-sent` only writes
`_viewer/adrop-queue.json` and fails safely if the viewer changed the queue meanwhile.
Scheduled jobs should not modify `_viewer/liked.json` or `_viewer/adrop-queue.json` otherwise.

## Cost and storage guardrails

| Guardrail | Default |
|---|---|
| Main Meta run charge cap (`capture_config.json`) | $2.50 |
| Jones Road keyword run cap | $0.50 |
| New-brands run cap (`new_brands_config.json`) | $1.30 |
| Instagram run cap (`ig_common.py`) | $3.00 |
| `apify_run.py` ceiling (`APIFY_MAX_CHARGE_USD`) | $3.00 |
| Bucket upload limit (`R2_LIMIT`) | 6 GB |
| Instagram stop line (`R2_IG_STOP_BYTES`) | 5.5 GB |

Keep total Apify spend per pull within the budget you set, and ask before anything that could
 incur charges. `scrapeAdDetails` must stay disabled.

## Script reference

| Script | Purpose |
|---|---|
| `paths.py` | resolves paths and loads `.env` |
| `r2_store.py` | S3/R2 access: `viewer-state`, `backup-viewer`, `get`, `size`, `list` |
| `media_sync.py` | download catalog media for duplicate checks (read-only on the bucket) |
| `make_input.py` | brands + prepared main and keyword actor inputs |
| `make_input_new.py` | prepared new-brands actor input |
| `apify_run.py` | optional: run a prepared actor call and save dataset pages |
| `prep_new_brands.py` | filter/normalise new-brands results |
| `select_window.py` | official selector (7-day window, impressions, dedupe, top N) |
| `langfilter.py` | English-only classifier |
| `combine_new.py` | merge new-brands selection into the main snapshot |
| `upload_media.py` | guarded upload of new media (`ONLY_BRAND` + `ONLY_ADS`) |
| `make_repo.py` | merged catalog files + publish checklist |
| `transcribe_new.py` | local faster-whisper transcripts |
| `tag_ads.py` | rule-based tags + review overrides |
| `build_insights.py` | build `ad-insights.json` |
| `adrop_handoff.py` | AD DROP payloads / mark sent |
| `ig_common.py` | Instagram helpers (URL parsing, storage wrappers) |
| `process_ig_queue.py` | Instagram saves: prepare / finish / backfill / status |
| `ig_extract.py` | Instagram OCR, brand and tag extraction |
| `import_ig_collection.py` | import one saved collection from an Instagram export |

## Legacy selectors

Kept for reference only; do not use them for routine pulls.

- `select_longest.py` — top 10 longest-running ads per brand (used for a one-off reset).
- `select_new.py` — variant of the longest-running selector.
- `process_capture.py` — older start-window/cap flow without impressions ranking or top-N.
