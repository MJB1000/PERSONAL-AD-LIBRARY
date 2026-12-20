#!/usr/bin/env python3
"""Official routine selector since 2026-11-26.

Usage:
  pipeline/.venv/bin/python select_window.py SNAPDIR --window-days 7 --top 5 [--asof 2026-11-26] [--limit-per-source 80]

SNAPDIR must contain:
  raw/*.json and optional raw-jr/*.json   dataset pages (lists, or {"items":[...]})
  brands.json                             [{"slug","page_id","url"}]
  backups/viewer-ads.before.json          current main public/data/ads.json
  viewer-state/removed-ads.json, viewer-state/downvoted.json

Keeps ads whose START date (AD_ARCHIVE_TZ, default Australia/Melbourne) is >= asof - window_days.
English only. Skips catalog / removed / downvoted ids. Ranks by highest impressions
(impressions_with_index); if a brand lacks comparable impression data, falls back to
the actor's most_recent order and notes it. Excludes creative duplicates (text / bytes /
poster dHash <= 6) against the catalog and already-picked ads, then adds the top N per brand.

Writes ads-viewer-shape.json, ads-final.json, ads-normalized.json (eligible before top-N),
upload-allowlist.json, _media_stats.json, and copies media into the snapshot and
the local media tree (VIEWER_MEDIA_DIR).
"""
import json, os, sys, glob, shutil, subprocess, datetime, hashlib, argparse, collections, re
from zoneinfo import ZoneInfo
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from langfilter import classify as lang_classify
    from PIL import Image
except ImportError:
    _venv_py = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.venv/bin/python')
    if os.path.exists(_venv_py) and os.path.realpath(sys.prefix) != os.path.realpath(os.path.dirname(os.path.dirname(_venv_py))):
        os.execv(_venv_py, [_venv_py, *sys.argv])
    sys.exit('Need lingua-language-detector and pillow: python3 -m venv pipeline/.venv && pipeline/.venv/bin/pip install lingua-language-detector pillow')

MEL = ZoneInfo(paths.TZ_NAME)
JR_PAGE_ID = '107371600800343'
LANE = 'creative-swipe'
VK = ['lane','brand_slug','page_name','page_id','ad_id','headline','body','description','caption','cta','cta_type','is_active','start_date','end_date','ads_library_link','link_url','display_format','posters','has_video','videos','impressions_text','impressions_index']
VIEWER_MEDIA = paths.VIEWER_MEDIA_DIR

ap = argparse.ArgumentParser()
ap.add_argument('snap')
ap.add_argument('--window-days', type=int, default=7)
ap.add_argument('--top', type=int, default=5)
ap.add_argument('--asof', default=None)
ap.add_argument('--limit-per-source', type=int, default=None)
ap.add_argument('--no-media', action='store_true')
A = ap.parse_args()
HERE = os.path.abspath(A.snap)
asof = datetime.date.fromisoformat(A.asof) if A.asof else datetime.datetime.now(MEL).date()
WINDOW_START = asof - datetime.timedelta(days=A.window_days)
WINDOW_START_S = WINDOW_START.isoformat()

limit = A.limit_per_source
for call_path in (f'{HERE}/actor-call.json',):
    if limit is None and os.path.exists(call_path):
        limit = json.load(open(call_path))['input'].get('limitPerSource', 80)
if limit is None:
    limit = 80

brands = json.load(open(f'{HERE}/brands.json'))
pid2slug = {str(b['page_id']): b['slug'] for b in brands}
base = json.load(open(f'{HERE}/backups/viewer-ads.before.json'))
catalog = {str(x['ad_id']) for x in base}
rm = json.load(open(f'{HERE}/viewer-state/removed-ads.json'))
dv = json.load(open(f'{HERE}/viewer-state/downvoted.json'))
blocked = {str(x['ad_id']) for x in rm.get('removed', [])} | {str(x['ad_id']) for x in dv.get('downvoted', [])}

def nz(v):
    return None if v is None or (isinstance(v, str) and not v.strip()) else v

def add(l, u):
    if u and isinstance(u, str) and u not in l:
        l.append(u)

def start_mel(x):
    ts = x.get('start_date')
    if ts is None:
        return None
    return datetime.datetime.fromtimestamp(int(ts), MEL).date()

def _mul(u):
    return {'k': 1e3, 'm': 1e6, 'b': 1e9}.get((u or '').lower(), 1)

def parse_imp_text(t):
    if not t or not str(t).strip():
        return None
    s = str(t).strip().lower().replace(',', '').replace(' ', '')
    s = s.replace('–', '-').replace('—', '-')
    m = re.match(r'^(?:<|≤|<=)(\d+(?:\.\d+)?)([kmb])?$', s)
    if m:
        return float(m.group(1)) * _mul(m.group(2)) * 0.5
    m = re.match(r'^(?:≥|>=)(\d+(?:\.\d+)?)([kmb])?$', s)
    if m:
        return float(m.group(1)) * _mul(m.group(2))
    m = re.match(r'^(\d+(?:\.\d+)?)([kmb])?-(\d+(?:\.\d+)?)([kmb])?$', s)
    if m:
        a = float(m.group(1)) * _mul(m.group(2))
        b = float(m.group(3)) * _mul(m.group(4) or m.group(2))
        return (a + b) / 2
    m = re.match(r'^(\d+(?:\.\d+)?)([kmb])?$', s)
    if m:
        return float(m.group(1)) * _mul(m.group(2))
    return None

def impression_score(x):
    iw = x.get('impressions_with_index') or {}
    idx = iw.get('impressions_index')
    text = iw.get('impressions_text')
    mid = parse_imp_text(text)
    comparable = (isinstance(idx, int) and idx >= 0) or (mid is not None)
    # higher index = higher impressions band; mid-range breaks ties
    key_idx = idx if isinstance(idx, int) and idx >= 0 else -1
    key_mid = mid if mid is not None else -1
    return comparable, (key_idx, key_mid)

def load_items(pattern, default_offset_base=0):
    files = sorted(glob.glob(pattern))
    items = []
    for f in files:
        d = json.load(open(f))
        if isinstance(d, dict):
            chunk = d.get('items') or []
            off0 = d.get('offset')
        else:
            chunk = d
            off0 = None
        for i, x in enumerate(chunk):
            if not isinstance(x, dict):
                continue
            if '_actor_offset' not in x:
                x = dict(x)
                x['_actor_offset'] = (off0 + i) if isinstance(off0, int) else (default_offset_base + len(items))
            items.append(x)
        if not isinstance(d, dict) or d.get('offset') is None:
            default_offset_base += len(chunk)
        else:
            default_offset_base = max(default_offset_base, (d.get('offset') or 0) + len(chunk))
    return items, default_offset_base

items, base_off = load_items(f'{HERE}/raw/*.json', 0)
jr_items, _ = load_items(f'{HERE}/raw-jr/*.json', base_off)
# Jones Road keyword results: keep only the official page; drop Whatnot etc.
jr_kept = []
jr_other = 0
for x in jr_items:
    if str(x.get('page_id')) == JR_PAGE_ID:
        jr_kept.append(x)
    else:
        jr_other += 1
items = items + jr_kept

seen = set(); uniq = []
for x in items:
    aid = str(x.get('ad_archive_id') or '')
    if aid and aid not in seen:
        seen.add(aid); uniq.append(x)

def nt(h, b):
    t = ' '.join(str(x or '') for x in (h, b))
    if '{{' in t:
        return None
    t = re.sub(r'\s+', ' ', re.sub(r'[^\w\s]', '', t.lower())).strip()
    return t if len(t) >= 12 else None

def dhash(path):
    try:
        im = Image.open(path).convert('L').resize((9, 8))
        px = list(im.getdata())
        return sum(1 << i for i in range(64) if px[(i // 8) * 9 + i % 8] > px[(i // 8) * 9 + i % 8 + 1])
    except Exception:
        return None

def sha(path):
    return hashlib.sha1(open(path, 'rb').read()).hexdigest() if os.path.exists(path) and os.path.getsize(path) > 0 else None

fp = collections.defaultdict(lambda: {'t': set(), 's': set(), 'd': []})
for a in base:
    f = fp[a['brand_slug']]
    t = nt(a.get('headline'), a.get('body'))
    if t:
        f['t'].add(t)
    p = f"{VIEWER_MEDIA}/{a['brand_slug']}/{a['ad_id']}/poster.jpg"
    if os.path.exists(p):
        f['s'].add(sha(p))
        d = dhash(p)
        if d is not None:
            f['d'].append(d)
    v = f"{VIEWER_MEDIA}/{a['brand_slug']}/{a['ad_id']}/video.mp4"
    if os.path.exists(v):
        h = sha(v)
        if h:
            f['s'].add(h)

def _get(url, path):
    r = subprocess.run(['curl', '-sSL', '--fail', '--retry', '1', '--connect-timeout', '8', '-m', '180', '-A', 'Mozilla/5.0', '-o', path, url], capture_output=True)
    ok = r.returncode == 0 and os.path.exists(path) and os.path.getsize(path) > 0
    if not ok and os.path.exists(path):
        os.remove(path)
    return ok

def dl(url, path):
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return True
    if _get(url, path):
        return True
    m = re.match(r'https://([^/]+\.fbcdn\.net)/', url)
    if m:
        h = m.group(1)
        alt = 'video.xx.fbcdn.net' if h.startswith('video') else 'scontent.xx.fbcdn.net'
        if h != alt and _get(url.replace(h, alt, 1), path):
            return True
    return False

def snapshot_copy_text(x):
    sn = x.get('snapshot') or {}
    b0 = sn.get('body')
    b0 = b0.get('text') if isinstance(b0, dict) else b0
    cards = sn.get('cards') or []
    if (not b0 or '{{' in str(b0)) and cards:
        b0 = cards[0].get('body') or b0
    headline = sn.get('title') or (cards[0].get('title') if cards else None)
    desc = sn.get('link_description')
    return b0, headline, desc, sn, cards

def media_urls(s):
    posters, videos = [], []
    for im in s.get('images') or []:
        add(posters, im.get('original_image_url') or im.get('resized_image_url'))
    for v in s.get('videos') or []:
        add(posters, v.get('video_preview_image_url'))
        add(videos, v.get('video_hd_url') or v.get('video_sd_url'))
    for cd in s.get('cards') or []:
        add(posters, cd.get('original_image_url') or cd.get('resized_image_url') or cd.get('video_preview_image_url'))
        add(videos, cd.get('video_hd_url') or cd.get('video_sd_url'))
    return posters, videos

def to_norm(slug, x, posters, videos):
    s = x.get('snapshot') or {}
    aid = str(x['ad_archive_id'])
    body = (s.get('body') or {}).get('text') if isinstance(s.get('body'), dict) else s.get('body')
    iw = x.get('impressions_with_index') or {}
    sd = start_mel(x)
    ed = x.get('end_date')
    end_s = None
    if x.get('end_date_formatted'):
        end_s = (x.get('end_date_formatted') or '')[:10] or None
    elif ed:
        end_s = datetime.datetime.fromtimestamp(int(ed), MEL).date().isoformat()
    idx = iw.get('impressions_index')
    return {
        'lane': LANE, 'brand_slug': slug, 'page_name': x.get('page_name') or s.get('page_name'),
        'page_id': str(x.get('page_id')), 'ad_id': aid, 'headline': nz(s.get('title')),
        'body': nz(body), 'description': nz(s.get('link_description')), 'caption': nz(s.get('caption')),
        'cta': nz(s.get('cta_text')), 'cta_type': nz(s.get('cta_type')), 'is_active': x.get('is_active'),
        'start_date': sd.isoformat() if sd else ((x.get('start_date_formatted') or '')[:10] or None),
        'end_date': end_s, 'ads_library_link': f'https://www.facebook.com/ads/library/?id={aid}',
        'link_url': nz(s.get('link_url')), 'display_format': s.get('display_format'),
        'posters': [], 'has_video': False, 'videos': [],
        'impressions_text': iw.get('impressions_text'),
        'impressions_index': None if idx in (None, -1) else idx,
        'input_url': x.get('url'), 'raw_poster_urls': posters, 'raw_video_urls': videos,
        '_actor_offset': x.get('_actor_offset', 10**9),
        '_comparable': impression_score(x)[0],
        '_imp_key': impression_score(x)[1],
    }

def download_media(n):
    slug, aid = n['brand_slug'], n['ad_id']
    d = f'{HERE}/media/{slug}/{aid}'
    os.makedirs(d, exist_ok=True)
    fails = []
    for i, u in enumerate(n['raw_poster_urls']):
        if dl(u, f'{d}/poster_src_{i}.jpg'):
            shutil.copyfile(f'{d}/poster_src_{i}.jpg', f'{d}/poster.jpg')
            n['posters'] = [f'media/{slug}/{aid}/poster.jpg']
            break
        fails.append({'brand': slug, 'ad_id': aid, 'kind': 'image', 'index': i})
    for i, u in enumerate(n['raw_video_urls']):
        if dl(u, f'{d}/video_{i}.mp4'):
            shutil.copyfile(f'{d}/video_{i}.mp4', f'{d}/video.mp4')
            n['videos'] = [f'media/{slug}/{aid}/video.mp4']
            n['has_video'] = True
            break
        fails.append({'brand': slug, 'ad_id': aid, 'kind': 'video', 'index': i})
    if n['posters']:
        dst = f"{VIEWER_MEDIA}/{slug}/{aid}"
        os.makedirs(dst, exist_ok=True)
        for fn in ('poster.jpg', 'video.mp4'):
            src = f'{d}/{fn}'
            if os.path.exists(src):
                shutil.copyfile(src, f'{dst}/{fn}')
    return fails

filt = {b['slug']: collections.Counter() for b in brands}
per = collections.defaultdict(list)
non_english = []
starts_by_brand = collections.defaultdict(list)

for x in uniq:
    slug = pid2slug.get(str(x.get('page_id')))
    if not slug:
        continue
    c = filt[slug]
    c['returned'] += 1
    sd = start_mel(x)
    aid = str(x.get('ad_archive_id') or '')
    if sd is not None:
        starts_by_brand[slug].append(sd)
    if sd is None or sd < WINDOW_START:
        c['older_than_window'] += 1
        continue
    if aid in catalog:
        c['already_in_catalog'] += 1
        continue
    if aid in blocked:
        c['removed_or_downvoted'] += 1
        continue
    b0, headline, desc, sn, cards = snapshot_copy_text(x)
    lc = lang_classify({'body': b0, 'headline': headline, 'description': desc})
    if lc['decision'] == 'non_english':
        c['non_english'] += 1
        non_english.append({'brand': slug, 'id': aid, 'language': lc['lang'], 'snippet': ' '.join(lc['text'].split())[:160]})
        continue
    if lc['decision'] == 'borderline_keep':
        c['language_borderline_kept'] += 1
    posters, videos = media_urls(sn)
    if not posters:
        c['no_poster_url'] += 1
        continue
    per[slug].append(to_norm(slug, x, posters, videos))

truncated = []
rank_notes = {}
for slug, dates in starts_by_brand.items():
    nret = filt[slug]['returned']
    if nret >= limit and dates and min(dates) >= WINDOW_START:
        truncated.append({'brand': slug, 'returned': nret, 'limit': limit, 'oldest_start': min(dates).isoformat(), 'newest_start': max(dates).isoformat()})
        filt[slug]['truncated_before_window'] = 1

fails = []
dup_log = []
keep = []
eligible = []

for slug in sorted(per):
    lst = list(per[slug])
    filt[slug]['eligible'] = len(lst)
    comparable_n = sum(1 for n in lst if n['_comparable'])
    if comparable_n == 0:
        lst.sort(key=lambda n: (n['_actor_offset'], n['ad_id']))
        mode = 'actor_order'
    elif comparable_n < len(lst):
        lst.sort(key=lambda n: (0 if n['_comparable'] else 1, (-n['_imp_key'][0], -n['_imp_key'][1]) if n['_comparable'] else (n['_actor_offset'], n['ad_id'])))
        mode = 'mixed_impressions_then_actor_order'
    else:
        lst.sort(key=lambda n: ((-n['_imp_key'][0], -n['_imp_key'][1]), n['_actor_offset'], n['ad_id']))
        mode = 'impressions'
    rank_notes[slug] = {'mode': mode, 'eligible': len(lst), 'with_impressions': comparable_n}
    filt[slug]['rank_mode'] = mode
    eligible.extend(lst)
    f = fp[slug]
    k = 0
    for n in lst:
        if k >= A.top:
            filt[slug]['over_top'] += 1
            continue
        t = nt(n.get('headline'), n.get('body'))
        if t and t in f['t']:
            filt[slug]['dup_text'] += 1
            dup_log.append({'brand': slug, 'ad_id': n['ad_id'], 'why': 'text'})
            continue
        if not A.no_media:
            fails += download_media(n)
        p = f"{HERE}/media/{slug}/{n['ad_id']}/poster.jpg"
        v = f"{HERE}/media/{slug}/{n['ad_id']}/video.mp4"
        if not n['posters'] or not os.path.exists(p):
            filt[slug]['no_poster_dropped'] += 1
            fails.append({'brand': slug, 'ad_id': n['ad_id'], 'kind': 'no_poster_dropped'})
            continue
        hs = [sha(p)] + ([sha(v)] if os.path.exists(v) else [])
        hs = [h for h in hs if h]
        d = dhash(p)
        why = None
        if any(h in f['s'] for h in hs):
            why = 'bytes'
        elif d is not None and any(bin(d ^ e).count('1') <= 6 for e in f['d']):
            why = 'dhash'
        if why:
            filt[slug][f'dup_{why}'] += 1
            dup_log.append({'brand': slug, 'ad_id': n['ad_id'], 'why': why})
            continue
        keep.append(n)
        k += 1
        if t:
            f['t'].add(t)
        f['s'].update(hs)
        if d is not None:
            f['d'].append(d)
    filt[slug]['kept'] = k

fallback_brands = sorted(s for s, n in rank_notes.items() if n['mode'] != 'impressions')
rank_summary = 'ranked by highest impressions (fallback actor most_recent order when a brand lacks comparable impression data)'
if fallback_brands:
    rank_summary += f"; fallback/mixed brands: {', '.join(fallback_brands)}"

json.dump(eligible, open(f'{HERE}/ads-normalized.json', 'w'), ensure_ascii=False, indent=1)
shape = [{k: n[k] for k in VK} for n in keep]
json.dump(shape, open(f'{HERE}/ads-viewer-shape.json', 'w'), ensure_ascii=False, indent=1)
json.dump(shape, open(f'{HERE}/ads-final.json', 'w'), ensure_ascii=False, indent=1)
json.dump([f"{n['brand_slug']}/{n['ad_id']}" for n in keep], open(f'{HERE}/upload-allowlist.json', 'w'))
stats = {
    'window_start': WINDOW_START_S,
    'asof': asof.isoformat(),
    'timezone': paths.TZ_NAME,
    'window_days': A.window_days,
    'top': A.top,
    'cap': A.top,
    'limit_per_source': limit,
    'items_in_dataset': len(uniq),
    'jones_road_other_pages_dropped': jr_other,
    'filter': {s: dict(c) for s, c in filt.items()},
    'rank_notes': rank_notes,
    'rank_summary': rank_summary,
    'fallback_brands': fallback_brands,
    'truncated_before_window': truncated,
    'dupes': dup_log,
    'non_english': non_english,
    'fails': fails,
}
json.dump(stats, open(f'{HERE}/_media_stats.json', 'w'), indent=1)
for s, c in filt.items():
    print(s, dict(c))
print('new ads', len(keep), 'window_start', WINDOW_START_S, 'asof', asof.isoformat(),
      'fails', len(fails), 'dupes', len(dup_log), 'truncated', len(truncated),
      'fallback/mixed', fallback_brands)
