#!/usr/bin/env python3
"""Shared helpers for the Instagram-saves pipeline (free except the Apify scrape).

State dir (durable): IG_STATE_DIR (default <repo>/work/ig-saves)
  saves-master.json      local copy of _viewer/ig-saves.json (R2 is the source of truth for the viewer)
  imports-pending.json   posts queued by import_ig_collection.py, waiting for process_ig_queue.py
  media/ig/<id>/...      local copies of downloaded media (used for transcription)
  runs/<stamp>/          one folder per processing run (plan, apify input, items, logs)
R2 objects:
  _viewer/ig-queue.json  written ONLY by the viewer (/api/ig-share and /api/ig/queue). Read-only here.
  _viewer/ig-saves.json  written ONLY by this pipeline (conditional put via r2_store.py).
  ig/<id>/poster.jpg, ig/<id>/video-N.mp4, ig/<id>/image-N.jpg   media, served by the viewer at /media/ig/...
"""
import json, os, re, subprocess, sys, time, urllib.request, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths
import r2_store
from datetime import datetime, timezone

STATE = paths.IG_STATE_DIR
PIPELINE = str(paths.PIPELINE_DIR)
QUEUE_KEY = '_viewer/ig-queue.json'
SAVES_KEY = '_viewer/ig-saves.json'
# apify/instagram-scraper, pay per result. BRONZE $0.0023, FREE tier $0.0027. Use the higher number for estimates.
APIFY_ACTOR = 'apify/instagram-scraper'
APIFY_PRICE_PER_POST = 0.0027
APIFY_RUN_CAP_USD = 3.0
R2_STOP_BYTES = r2_store.ig_stop_bytes()   # R2_IG_STOP_BYTES, default 5.5 GB, below the 6 GB line (R2 free tier is 10 GB)
MAX_VIDEO_BYTES = 80_000_000        # skip single videos bigger than this (keep poster + caption)
UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'

# Same rules as the viewer's src/lib/igUrl.ts
IG_RX = re.compile(r'https?://(?:www\.|m\.)?instagram\.com/(?:[A-Za-z0-9._]{1,30}/)?(p|reel|reels|tv)/([A-Za-z0-9_-]{5,64})', re.I)
IG_SHARE_RX = re.compile(r'https?://(?:www\.)?instagram\.com/share/(?:(p|reel|reels|tv)/)?([A-Za-z0-9_-]{5,64})', re.I)

def now_iso():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

def parse_ig_url(text):
    """-> dict(id, shortcode, kind, url) or None. Accepts any text containing an Instagram post/reel URL."""
    if not text: return None
    m = IG_SHARE_RX.search(text)
    if m:
        kind = (m.group(1) or 'p').lower()
        kind = 'reel' if kind in ('reel', 'reels') else kind
        tok = m.group(2)
        return {'id': 'share-' + tok, 'shortcode': None, 'kind': 'share',
                'url': f'https://www.instagram.com/share/{kind}/{tok}/'}
    m = IG_RX.search(text)
    if m:
        kind = m.group(1).lower()
        kind = 'reel' if kind in ('reel', 'reels') else kind
        code = m.group(2)
        return {'id': code, 'shortcode': code, 'kind': kind, 'url': f'https://www.instagram.com/{kind}/{code}/'}
    return None

def _from_url_or_next(u):
    """Canonical post from a URL; also looks inside ?next=/reel/XXXX/ (Instagram's login redirect)."""
    p = parse_ig_url(u)
    if p and p['kind'] != 'share': return p
    try:
        nxt = urllib.parse.parse_qs(urllib.parse.urlparse(u).query).get('next') or []
        for n in nxt:
            q = parse_ig_url('https://www.instagram.com' + urllib.parse.unquote(n) if n.startswith('/') else n)
            if q and q['kind'] != 'share': return q
    except Exception:
        pass
    return None

def canonical_from_html(html):
    for rx in (r'<link[^>]+rel="canonical"[^>]+href="([^"]+)"', r'<meta[^>]+property="og:url"[^>]+content="([^"]+)"', r'"canonical_url":"([^"]+)"'):
        m = re.search(rx, html or '')
        if m:
            p = _from_url_or_next(m.group(1).replace('\\/', '/'))
            if p: return p
    return None

def resolve_share(url):
    """instagram.com/share/... links redirect to the real post. Returns the canonical post dict or None.
    Tries the redirect target (and ?next=), then the page's canonical/og:url. Public pages only, no login."""
    for ua in ('facebookexternalhit/1.1', UA):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': ua}, method='GET')
            with urllib.request.urlopen(req, timeout=20) as r:
                p = _from_url_or_next(r.geturl())
                if p: return p
                p = canonical_from_html(r.read(600000).decode('utf-8', 'ignore'))
                if p: return p
        except Exception:
            continue
    return None

IG_READ_KEYS = {QUEUE_KEY, SAVES_KEY}
IG_MEDIA_KEY = re.compile(r'^ig/[A-Za-z0-9_-]{5,64}/(poster\.jpg|video-\d{1,2}\.mp4|image-\d{1,2}\.jpg)$')

def r2_get_json(key, tmpdir=None):
    """Read _viewer/ig-queue.json or _viewer/ig-saves.json. -> (data or None, etag, missing)"""
    if key not in IG_READ_KEYS: raise ValueError('only the Instagram queue/saves keys can be read here')
    return r2_store.get_json_with_etag(key)

def r2_size():
    return r2_store.bucket_size()

def r2_put_media(key, path):
    if not IG_MEDIA_KEY.match(key or ''): raise ValueError('put-media key must match ig/<shortcode>/(poster.jpg|video-N.mp4|image-N.jpg)')
    r2_store.upload_file(key, path)

def r2_get_media(key, dst):
    if not IG_MEDIA_KEY.match(key or ''): raise ValueError('get-media key must match ig/<shortcode>/(poster.jpg|video-N.mp4|image-N.jpg)')
    if not r2_store.download(key, dst): raise FileNotFoundError(key)

def r2_put_saves(path, etag):
    """Conditional write of _viewer/ig-saves.json ONLY. -> 0 ok, 4 = precondition failed (re-read + merge + retry)"""
    with open(path, 'rb') as f: body = f.read()
    return r2_store.put_json_conditional(SAVES_KEY, body, etag or 'missing')

def load_json(path, default):
    try:
        with open(path) as f: return json.load(f)
    except FileNotFoundError:
        return default

def save_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w') as f: json.dump(data, f, indent=1, ensure_ascii=False)
    os.replace(tmp, path)

def queue_items(queue):
    """Tolerant read of _viewer/ig-queue.json (object with items[] or bare list)."""
    if not queue: return [], set()
    items = queue if isinstance(queue, list) else queue.get('items') or []
    hidden = set() if isinstance(queue, list) else set(queue.get('hidden') or [])
    good = []
    for it in items:
        if not isinstance(it, dict) or not it.get('id') or not it.get('url'): continue
        good.append(it)
    return good, hidden

def download(url, dst, max_bytes=None):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=120) as r:
        n = int(r.headers.get('Content-Length') or 0)
        if max_bytes and n and n > max_bytes: raise ValueError(f'too big ({n} bytes)')
        tmp = dst + '.part'; got = 0
        with open(tmp, 'wb') as f:
            while True:
                chunk = r.read(1 << 20)
                if not chunk: break
                got += len(chunk)
                if max_bytes and got > max_bytes: raise ValueError('too big')
                f.write(chunk)
    os.replace(tmp, dst)
    return os.path.getsize(dst)
