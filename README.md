# Personal Ad Library

A private, mobile-first library of competitor ads from the Meta Ad Library, plus Instagram
posts you save to it. Browse and vote on creatives, search their copy and transcripts, filter
by AI-style tags, and queue favourites for follow-up. Capture, transcription, OCR and tagging
run on your own machine with free, local tools; the only paid service is the Apify scraping,
which is capped per run.

The project is platform-agnostic: a standard Next.js app, any S3-compatible bucket
(Cloudflare R2 by default), and Python scripts that run on a laptop, a VPS or CI.

## Features

- **Vote** — swipe through new ads and upvote or downvote them; downvoted ads stay out of future pulls.
- **Browse** — the full library by brand, with filters.
- **Search** — search ad copy, headlines and video transcripts.
- **AI Tags & Transcripts** — hook, angle, offer, format and production tags, plus local
  faster-whisper transcripts for video ads.
- **Instagram Saves** — share Instagram posts/reels to the library; they are scraped, stored,
  transcribed, OCR'd and tagged, with brand, product and discount-code extraction.
- **Variant Grouping** — near-duplicate creatives are grouped so the library shows one card per variant set.
- **AD DROP queue** — "Send to AD DROP" collects ads, and `pipeline/adrop_handoff.py` exports them
  with copy, transcript, tags and links.

## Repository layout

```
src/         Next.js app (pages, API routes, components, library code)
public/data/ catalog JSON (`ads.json`, `brands-seed.json`, `ad-insights.json`, `variant-groups.json`)
pipeline/    capture, selection, storage, transcription, tagging and Instagram scripts
docs/        architecture, design, pipeline and deployment documentation
```

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — system architecture, data model and storage layout
- [docs/DESIGN.md](docs/DESIGN.md) — UI and design details
- [docs/PIPELINE.md](docs/PIPELINE.md) — capture, filtering, dedupe, media, insights, Instagram saves
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — hosting, bucket setup, schedules and automation

## Quickstart: viewer

```bash
npm ci
cp .env.example .env.local      # set VIEWER_PASSWORD and the bucket settings
npm run dev                     # http://localhost:3000
```

## Quickstart: pipeline

```bash
python3 -m venv pipeline/.venv
pipeline/.venv/bin/pip install -r pipeline/requirements.txt   # plus ffmpeg/ffprobe and curl
cp pipeline/.env.example .env                                 # fill in; never commit .env

python3 pipeline/r2_store.py size                             # check bucket access
python3 pipeline/process_ig_queue.py status                   # Instagram saves status
```

A full Meta pull is described step by step in
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#7-running-a-meta-pull-end-to-end).

## Security & privacy

- This repository is public. Keep secrets in environment variables or your host's secret
  store; never commit `.env` files, bucket credentials, API tokens or passwords.
- The viewer is password-gated. Use a strong `VIEWER_PASSWORD`.
- The pipeline never logs in to Instagram; only public post URLs are sent to Apify.
- Transcription, OCR, language detection and tagging run locally; no ad content is sent to AI APIs.
- Media uploads are restricted to explicitly listed new ads (`ONLY_BRAND` + `ONLY_ADS`) and
  stop before the bucket passes the configured size limit.
