# Deployment & automation

Personal Ad Library is platform-agnostic: a standard Next.js app, a standard
S3-compatible bucket, Apify for scraping, and Python scripts that run anywhere
Python, ffmpeg and cron (or any scheduler) are available. Nothing depends on a
specific machine, host or vendor account.

- [1. Components](#1-components)
- [2. Configuration](#2-configuration)
- [3. Object storage (Cloudflare R2 or any S3-compatible bucket)](#3-object-storage)
- [4. Deploying the Next.js app](#4-deploying-the-nextjs-app)
- [5. Apify](#5-apify)
- [6. Pipeline host setup](#6-pipeline-host-setup)
- [7. Running a Meta pull end to end](#7-running-a-meta-pull-end-to-end)
- [8. Scheduled jobs](#8-scheduled-jobs)
- [9. GitHub Actions](#9-github-actions)
- [10. Backups and recovery](#10-backups-and-recovery)
- [11. Security checklist](#11-security-checklist)

## 1. Components

| Component | What it is | Where it runs |
|---|---|---|
| Viewer | Next.js app (password-gated) with Vote, Browse, Search, tags, transcripts, Instagram saves, variant groups, AD DROP | Vercel, Docker/Node, or any Node host |
| Catalog data | `public/data/ads.json`, `brands-seed.json`, `ad-insights.json`, `variant-groups.json` | committed in the repository, served by the app |
| Media + state | ad media, Instagram media, `_viewer/*.json` state | Cloudflare R2 or any S3-compatible bucket |
| Capture | Apify actors | Apify cloud |
| Pipeline | Python scripts in `pipeline/` | laptop, VPS, CI runner |

## 2. Configuration

Copy [`pipeline/.env.example`](../pipeline/.env.example) to `.env` in the repository root and
fill it in. The viewer app has its own environment (see its `.env.example`), which typically
includes `VIEWER_PASSWORD`, the bucket credentials and `IG_SHARE_TOKEN`.

| Variable | Purpose |
|---|---|
| `VIEWER_PASSWORD` | viewer login password (choose a strong one) |
| `VIEWER_BASE_URL` | public URL of the deployed viewer |
| `IG_SHARE_TOKEN` | shared secret for the Instagram share endpoint (viewer app) |
| `R2_ACCOUNT_ID` or `S3_ENDPOINT` | bucket endpoint |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | bucket credentials |
| `R2_BUCKET` | bucket name |
| `R2_LIMIT`, `R2_IG_STOP_BYTES` | storage guards (6 GB / 5.5 GB) |
| `APIFY_TOKEN`, `APIFY_MAX_CHARGE_USD` | Apify API token and per-run ceiling |
| path variables | see [PIPELINE.md](PIPELINE.md#paths-and-configuration) |

Never commit `.env` or print secret values in logs.

## 3. Object storage

### Cloudflare R2

1. Create a bucket (for example `personal-ad-library-media`). Keep it private; the viewer
   serves media through its own authenticated media route.
2. Create an R2 API token with **Object Read & Write** scoped to that bucket.
3. Set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`.
   The endpoint is `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`.
4. Stay within the free tier (10 GB storage; generous free operation counts). The pipeline
   refuses uploads that would push the bucket past `R2_LIMIT` (6 GB) and the Instagram
   pipeline stops adding media at `R2_IG_STOP_BYTES` (5.5 GB).

### Other S3-compatible providers

Set `S3_ENDPOINT` (full URL), `S3_REGION`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and
`R2_SECRET_ACCESS_KEY` (or the `AWS_*` aliases). The provider must support conditional
writes with `If-Match` / `If-None-Match` on `PutObject`, which the Instagram saves and
AD DROP merges use. Adjust `R2_LIMIT` to your provider's free allowance.

### Bucket layout

```
{brand_slug}/{ad_id}/poster.jpg
{brand_slug}/{ad_id}/video.mp4
ig/<shortcode>/poster.jpg
ig/<shortcode>/video-N.mp4
ig/<shortcode>/image-N.jpg
_viewer/liked.json          likes (viewer writes)
_viewer/downvoted.json      downvoted ad ids (viewer writes; pipeline reads)
_viewer/removed-ads.json    removed ad ids (pipeline reads)
_viewer/adrop-queue.json    AD DROP queue (viewer writes; handoff marks sent)
_viewer/ig-queue.json       Instagram share queue (viewer writes; pipeline reads)
_viewer/ig-saves.json       processed Instagram saves (pipeline writes)
```

State files are created on demand. For a fresh install you can start with empty documents,
for example `{"removed": []}` and `{"downvoted": []}`; `r2_store.py viewer-state` writes
empty files locally when the objects do not exist yet.

```bash
python3 pipeline/r2_store.py size              # bucket bytes / objects
python3 pipeline/r2_store.py list _viewer/      # state objects
python3 pipeline/r2_store.py backup-viewer ./backup-viewer
```

## 4. Deploying the Next.js app

### Vercel

1. Import the GitHub repository as a Next.js project.
2. Add the viewer's environment variables (at least `VIEWER_PASSWORD`, bucket credentials,
   `IG_SHARE_TOKEN`) for Production and Preview.
3. Deploy. Pushes to `main` redeploy automatically.

### Docker / Node

```bash
npm ci
npm run build
npm start            # serves on port 3000; put a reverse proxy with HTTPS in front
```

Example `Dockerfile`:

```dockerfile
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
EXPOSE 3000
CMD ["npm", "start"]
```

Pass secrets at runtime (`docker run --env-file .env ...`), never bake them into the image.
Any platform that runs Node 20+ (a VPS with systemd, Fly.io, Render, Railway, etc.) works the
same way.

After deploying, log in with `VIEWER_PASSWORD` and check that the catalog, media, likes and
Instagram saves load.

## 5. Apify

1. Create an Apify account and an API token; set `APIFY_TOKEN` on the pipeline host.
2. Set a monthly usage limit in the Apify console that matches your budget.
3. Actors used:
   - `curious_coder/facebook-ads-library-scraper` for Meta Ad Library,
   - `apify/instagram-scraper` for Instagram posts.
4. Always pass a per-run charge cap (`maxTotalChargeUsd`); the prepared call files include one,
   and `apify_run.py` never exceeds `APIFY_MAX_CHARGE_USD`.

## 6. Pipeline host setup

```bash
git clone https://github.com/<your-account>/PERSONAL-AD-LIBRARY.git
cd PERSONAL-AD-LIBRARY
sudo apt-get install -y python3 python3-venv ffmpeg curl   # or your OS equivalent
python3 -m venv pipeline/.venv
pipeline/.venv/bin/pip install -r pipeline/requirements.txt
cp pipeline/.env.example .env && $EDITOR .env
python3 pipeline/r2_store.py size                          # checks bucket access
```

Add `work/` (the default `AD_ARCHIVE_ROOT`) and `.env` to `.gitignore`.
Back up `work/insights/` and `work/ig-saves/` if you want to keep local masters.

## 7. Running a Meta pull end to end

```bash
set -a; . ./.env; set +a
D=$(date +%F); SNAP="$PWD/work/snapshots/capture-$D"
mkdir -p "$SNAP"/{raw,raw-jr,backups,viewer-state,media}
git pull --ff-only
cp public/data/ads.json "$SNAP/backups/viewer-ads.before.json"
cp public/data/brands-seed.json "$SNAP/backups/viewer-brands-seed.before.json"
python3 pipeline/r2_store.py viewer-state "$SNAP/viewer-state"
python3 pipeline/media_sync.py

# inputs + capture
python3 pipeline/make_input.py "$SNAP" --limit-per-source 80 --period last7d
python3 pipeline/apify_run.py "$SNAP/actor-call.json" --out "$SNAP/raw"
python3 pipeline/apify_run.py "$SNAP/actor-call-jones-road.json" --out "$SNAP/raw-jr"

# optional new-brands lane
mkdir -p "$SNAP/new"/{raw-new,backups,viewer-state,media}
cp "$SNAP"/backups/* "$SNAP/new/backups/"; cp "$SNAP"/viewer-state/* "$SNAP/new/viewer-state/"
python3 pipeline/make_input_new.py "$SNAP/new"
python3 pipeline/apify_run.py "$SNAP/new/actor-call-new.json" --out "$SNAP/new/raw-new"
python3 pipeline/prep_new_brands.py "$SNAP/new"
pipeline/.venv/bin/python pipeline/select_window.py "$SNAP/new" --window-days 7 --top 3 --limit-per-source 30

# selection
pipeline/.venv/bin/python pipeline/select_window.py "$SNAP" --window-days 7 --top 5
[ -f "$SNAP/new/ads-viewer-shape.json" ] && python3 pipeline/combine_new.py "$SNAP"

# upload new media only, per brand, plan first
for b in $(python3 -c "import json,sys;print(' '.join(sorted({k.split('/')[0] for k in json.load(open(sys.argv[1]))})))" "$SNAP/upload-allowlist.json"); do
  python3 pipeline/upload_media.py plan --brand "$b" --allowlist "$SNAP/upload-allowlist.json" || exit 1
done
for b in $(python3 -c "import json,sys;print(' '.join(sorted({k.split('/')[0] for k in json.load(open(sys.argv[1]))})))" "$SNAP/upload-allowlist.json"); do
  python3 pipeline/upload_media.py upload --brand "$b" --allowlist "$SNAP/upload-allowlist.json" || exit 1
done
python3 pipeline/upload_media.py verify-new --allowlist "$SNAP/upload-allowlist.json"

# merge
python3 pipeline/make_repo.py "$SNAP" --main "$(git rev-parse HEAD)" \
  --ads-blob "$(git rev-parse HEAD:public/data/ads.json)" \
  --seed-blob "$(git rev-parse HEAD:public/data/brands-seed.json)"

# insights
python3 -c "import json;json.dump([a['ad_id'] for a in json.load(open('$SNAP/ads-viewer-shape.json'))],open('$SNAP/new-ids.txt','w'))"
python3 pipeline/transcribe_new.py --ads "$SNAP/merged-for-repo/ads.json" --out work/insights/transcripts.json --workers 4
python3 pipeline/tag_ads.py --ads "$SNAP/merged-for-repo/ads.json" --transcripts work/insights/transcripts.json \
  --out work/insights/tags.json --overrides work/insights/tag-overrides.json --only-new --review-out "$SNAP/tag-review.txt"
# review $SNAP/tag-review.txt, write corrections to work/insights/tag-overrides.json, re-run tag_ads.py
python3 pipeline/build_insights.py --ads "$SNAP/merged-for-repo/ads.json" --base public/data/ad-insights.json \
  --out "$SNAP/merged-for-repo/ad-insights.json"

# publish
cp "$SNAP/merged-for-repo/ads.json" "$SNAP/merged-for-repo/brands-seed.json" "$SNAP/merged-for-repo/ad-insights.json" public/data/
npm ci && npm run build
git add public/data && git commit -m "Add new ads from the $D capture" && git push
# after the deploy is live:
npm run group-variants -- --base "$VIEWER_BASE_URL" --password "$VIEWER_PASSWORD"
git add public/data/variant-groups.json && git commit -m "Group variants for the $D capture" && git push
```

Catalog files live in `public/data/`. After deploy, run `npm run group-variants` (package.json
script: `node --experimental-strip-types scripts/group-variants.ts`).
Commit or push only through the review process you prefer (direct push or pull request).

## 8. Scheduled jobs

Three jobs keep the library current. With cron, set the timezone explicitly
(`CRON_TZ`) and load the environment from `.env`.

| Job | Schedule (cron) | What it does |
|---|---|---|
| Meta pull | `52 9 */3 * *` | every 3 days at 09:52: capture, select, upload, merge, insights, publish |
| Instagram saves | `0 1,7,13,19 * * *` | every 6 hours: process queued/imported Instagram posts |
| Uptime check | `47 7-21/2 * * *` | every 2 hours from 07:47 to 21:47: check the viewer responds |

Example wrapper scripts (put them in `scripts/ops/`, `chmod +x`):

`scripts/ops/ig-saves.sh`
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; . ./.env; set +a
out=$(python3 pipeline/process_ig_queue.py prepare)
echo "$out"
echo "$out" | grep -q "NOTHING TO DO" && exit 0
echo "$out" | grep -q "^STOP:" && exit 0
run=$(echo "$out" | python3 -c "import sys,re;m=re.search(r'\"run\": \"([^\"]+)\"',sys.stdin.read());print(m.group(1) if m else '')")
[ -n "$run" ] || exit 0
if python3 -c "import json,sys;sys.exit(0 if json.load(open(sys.argv[1]))['directUrls'] else 1)" "$run/apify-input.json"; then
  python3 pipeline/apify_run.py "$run/apify-input.json" --actor apify/instagram-scraper --out "$run" --name apify-items
  python3 pipeline/process_ig_queue.py finish --run "$run" --items "$run/apify-items.json"
else
  python3 pipeline/process_ig_queue.py finish --run "$run" --items none
fi
```

`scripts/ops/uptime.sh`
```bash
#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/../.."
set -a; . ./.env; set +a
code=$(curl -s -o /dev/null -w '%{http_code}' -m 20 "$VIEWER_BASE_URL/login")
if [ "$code" != "200" ]; then
  echo "$(date -Is) viewer unhealthy: HTTP $code" >&2
  exit 1
fi
```

Crontab (`crontab -e`):

```cron
CRON_TZ=Australia/Melbourne
52 9 */3 * *      /path/to/PERSONAL-AD-LIBRARY/scripts/ops/meta-pull.sh   >> /path/to/logs/meta-pull.log 2>&1
0 1,7,13,19 * * * /path/to/PERSONAL-AD-LIBRARY/scripts/ops/ig-saves.sh    >> /path/to/logs/ig-saves.log 2>&1
47 7-21/2 * * *   /path/to/PERSONAL-AD-LIBRARY/scripts/ops/uptime.sh      >> /path/to/logs/uptime.log 2>&1
```

`meta-pull.sh` can be the commands from section 7. Decide how publishing works: either push
automatically with a deploy key, or stop after `merged-for-repo/` and review before committing.
Scheduled jobs must never modify `_viewer/liked.json` or `_viewer/adrop-queue.json`, and must
never write `_viewer/ig-queue.json`.

systemd timers, launchd, Windows Task Scheduler or a hosted cron service work the same way.

## 9. GitHub Actions

Because the repository is public, keep every credential in **repository secrets** and never in
workflow files. Note that scheduled workflows can spend Apify credit unattended; keep the
Apify monthly limit and per-run caps in place.

`.github/workflows/ig-saves.yml`
```yaml
name: Instagram saves
on:
  schedule:
    - cron: "0 1,7,13,19 * * *"   # UTC
  workflow_dispatch:
jobs:
  process:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - run: sudo apt-get update && sudo apt-get install -y ffmpeg
      - run: pip install -r pipeline/requirements.txt
      - uses: actions/cache@v4
        with:
          path: ~/.cache/huggingface
          key: whisper-small-en
      - run: scripts/ops/ig-saves.sh
        env:
          R2_ACCOUNT_ID: ${{ secrets.R2_ACCOUNT_ID }}
          R2_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}
          R2_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}
          R2_BUCKET: ${{ secrets.R2_BUCKET }}
          APIFY_TOKEN: ${{ secrets.APIFY_TOKEN }}
```

Instagram state in `IG_STATE_DIR` is only a local cache; `_viewer/ig-saves.json` in the bucket
is the source of truth, so CI runs are fine without persisting `work/`. For the Meta pull,
cache or commit nothing from `work/`; the insights masters can be rebuilt from
`ad-insights.json` if lost. GitHub cron runs in UTC, so convert the local times you want.

## 10. Backups and recovery

- Catalog JSON is versioned in git; any commit can be restored.
- `python3 pipeline/r2_store.py backup-viewer DIR` downloads all `_viewer/` state.
- Media can be re-downloaded from Meta/Instagram only while the source URLs are alive, so treat
  the bucket as the durable copy and avoid deletes unless intended.
- Before a pull, the snapshot's `backups/` folder holds the catalog as it was.

## 11. Security checklist

- The repository is public: no secrets, account ids, passwords, private URLs or personal paths.
- Use a strong `VIEWER_PASSWORD`; rotate `IG_SHARE_TOKEN` if it leaks.
- Scope bucket tokens to one bucket with the minimum permissions.
- Never use an Instagram login for scraping; only public post URLs are sent to Apify.
- Ask before enabling anything paid (storage beyond the free tier, higher Apify limits, paid APIs).
