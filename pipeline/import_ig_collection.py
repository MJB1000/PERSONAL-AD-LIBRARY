#!/usr/bin/env python3
"""One-off import of ONE saved collection from your Instagram data export (JSON format).

  python3 import_ig_collection.py --export <export.zip | unzipped folder | saved_collections.json> --list
  python3 import_ig_collection.py --export <...> --collection "<name>" --dry-run
  python3 import_ig_collection.py --export <...> --collection "<name>"

- Finds saved_collections.json anywhere in the export (current path:
  your_instagram_activity/saved/saved_collections.json; older exports: saved/saved_collections.json).
- Format (Meta "Download your information", JSON): {"saved_saved_collections": [ ... ]}, a flat list where a
  collection header {"title": "Collection", "string_map_data": {"Name": {"value": "<name>"}, "Creation Time": ..,
  "Update Time": ..}} is followed by its posts {"string_map_data": {"Name": {"value": "<owner>", "href":
  "https://www.instagram.com/p/<code>/"}, "Added Time": {"timestamp": <unix>}}} until the next header.
  Newer label_values-style entries ({"label_values": [{"label": "Name", "value": .., "href": ..}], ...}) are
  handled too. Meta writes UTF-8 as Latin-1 escapes; names are repaired before matching.
- Collection match is case/space/emoji-insensitive; if none matches, prints available names (exit 2).
- Only that collection's post/reel URLs are taken. --dry-run prints URLs + Apify cost estimate and writes nothing.
- Without --dry-run it appends the posts to <IG_STATE_DIR>/imports-pending.json; the next
  "process_ig_queue.py prepare/finish" run scrapes, stores, transcribes and tags them (same path as shares).
- Never logs in to Instagram and never uses your Instagram credentials; only public post URLs go to Apify.
"""
import argparse, io, json, os, re, sys, unicodedata, zipfile
from datetime import datetime, timezone
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ig_common import parse_ig_url, load_json, save_json, now_iso, STATE, APIFY_PRICE_PER_POST, APIFY_RUN_CAP_USD

IMPORTS = os.path.join(STATE, 'imports-pending.json')
AVG_MB_PER_POST = 6.0   # rough R2 estimate (reels ~9 MB/min at 720p, images ~0.3 MB)
BATCH = 300             # process_ig_queue.py prepare --max-posts default

def fix_mojibake(s):
    if not isinstance(s, str): return s
    try: return s.encode('latin-1').decode('utf-8')
    except (UnicodeEncodeError, UnicodeDecodeError): return s

def norm(s):
    s = unicodedata.normalize('NFKC', fix_mojibake(s or '')).casefold()
    s = ''.join(ch for ch in s if unicodedata.category(ch)[0] in 'LN' or ch == ' ')
    return re.sub(r'\s+', ' ', s).strip()

def read_export(path):
    """Return (json_obj, where) for saved_collections.json, or raise SystemExit with a helpful message."""
    if os.path.isfile(path) and path.lower().endswith('.json'):
        return json.load(open(path, 'rb')), path
    names = []
    if os.path.isfile(path) and zipfile.is_zipfile(path):
        z = zipfile.ZipFile(path); names = z.namelist()
        hit = [n for n in names if n.endswith('saved_collections.json')]
        if hit:
            hit.sort(key=lambda n: ('your_instagram_activity' not in n, len(n)))
            return json.loads(z.read(hit[0])), f'{path}!{hit[0]}'
    elif os.path.isdir(path):
        for root, _, files in os.walk(path):
            for f in files:
                names.append(os.path.join(root, f))
                if f == 'saved_collections.json':
                    p = os.path.join(root, f); return json.load(open(p, 'rb')), p
    else:
        raise SystemExit(f'not found: {path}')
    if any(n.endswith('saved_collections.html') for n in names):
        raise SystemExit('This export is in HTML format. Please request it again in Instagram > Accounts Center > '
                         'Your information and permissions > Download your information, choosing Format: JSON.')
    if any(n.endswith('saved_posts.json') for n in names):
        raise SystemExit('The export has saved_posts.json but no saved_collections.json: there are no collections '
                         'in it (or Saved collections was not ticked when requesting the export).')
    raise SystemExit('No saved_collections.json in this export. Request "Saved" (JSON) under Download your information.')

def entry_fields(e):
    """Normalise one list entry -> (is_header, name, href, ts)."""
    if 'string_map_data' in e:
        sm = e.get('string_map_data') or {}
        name_obj = sm.get('Name') or {}
        name = name_obj.get('value'); href = name_obj.get('href')
        ts = (sm.get('Added Time') or {}).get('timestamp') or (sm.get('Creation Time') or {}).get('timestamp')
        header = (e.get('title') == 'Collection') or (not href and ('Creation Time' in sm or 'Update Time' in sm))
        if not header and not href:  # some exports put the link on another key
            for v in sm.values():
                if isinstance(v, dict) and v.get('href'): href = v['href']; break
        return header, name, href, ts
    if 'label_values' in e:
        lv = {x.get('label'): x for x in e.get('label_values') or [] if isinstance(x, dict)}
        name = (lv.get('Name') or lv.get('Collection') or {}).get('value')
        href = next((x.get('href') for x in lv.values() if x.get('href')), None)
        header = e.get('title') == 'Collection' or (not href and name is not None)
        return header, name, href, e.get('timestamp')
    return False, None, None, None

def parse_collections(data):
    """-> ordered dict {display_name: [ {url, owner, added_at} ]}"""
    rows = None
    if isinstance(data, dict):
        rows = data.get('saved_saved_collections')
        if rows is None:
            rows = next((v for v in data.values() if isinstance(v, list)), None)
    elif isinstance(data, list):
        rows = data
    if not isinstance(rows, list): raise SystemExit('Unrecognised saved_collections.json format.')
    cols, cur = {}, None
    for e in rows:
        if not isinstance(e, dict): continue
        header, name, href, ts = entry_fields(e)
        if header:
            cur = fix_mojibake(name) or '(unnamed)'
            cols.setdefault(cur, []); continue
        if not href: continue
        if cur is None: cur = '(no collection header)'; cols.setdefault(cur, [])
        cols[cur].append({'url': href, 'owner': fix_mojibake(name), 'added_at': ts})
    return cols

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--export', required=True); ap.add_argument('--collection')
    ap.add_argument('--list', action='store_true'); ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()
    data, where = read_export(a.export)
    cols = parse_collections(data)
    print(f'read {where}: {len(cols)} collections')
    if a.list or not a.collection:
        for n, posts in cols.items(): print(f'  {n!r}: {len(posts)} saved')
        if not a.collection: return
    want = norm(a.collection)
    match = [n for n in cols if norm(n) == want] or [n for n in cols if want and want in norm(n)]
    if len(match) != 1:
        print(('No collection matches' if not match else 'Several collections match') + f' {a.collection!r}. Available:')
        for n, posts in cols.items(): print(f'  {n!r}: {len(posts)} saved')
        sys.exit(2)
    name = match[0]
    posts, seen, skipped = [], set(), []
    for p in cols[name]:
        parsed = parse_ig_url(p['url'])
        if not parsed or parsed['kind'] == 'share': skipped.append(p['url']); continue
        if parsed['id'] in seen: continue
        seen.add(parsed['id'])
        added = None
        if p.get('added_at'):
            added = datetime.fromtimestamp(int(p['added_at']), timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        posts.append({'id': parsed['id'], 'shortcode': parsed['shortcode'], 'url': parsed['url'], 'owner': p.get('owner'),
                      'added_at': added, 'collection': name})
    est = len(posts) * APIFY_PRICE_PER_POST
    runs = -(-len(posts) // BATCH) if posts else 0
    print(f'collection {name!r}: {len(posts)} posts/reels ({len(skipped)} other links skipped)')
    for p in posts: print('  ', p['url'], ('@' + p['owner']) if p.get('owner') else '')
    print(f'Apify estimate: USD {est:.2f} (apify/instagram-scraper at ~USD {APIFY_PRICE_PER_POST}/post; '
          f'{runs} processing run(s) of <= {BATCH} posts, each capped at USD {APIFY_RUN_CAP_USD:.2f})')
    print(f'R2 estimate: ~{len(posts) * AVG_MB_PER_POST / 1000:.2f} GB (rough; reels ~9 MB/min). The pipeline stops at 5.5 GB total.')
    if a.dry_run:
        print('DRY RUN: nothing written.'); return
    imp = load_json(IMPORTS, {'version': 1, 'items': []})
    have = {x['id'] for x in imp['items']}
    new = [p for p in posts if p['id'] not in have]
    imp['items'] += new; imp['updated_at'] = now_iso()
    save_json(IMPORTS, imp)
    print(f'queued {len(new)} new posts in {IMPORTS} ({len(posts) - len(new)} were already there). '
          'Next: process_ig_queue.py prepare -> Apify -> finish.')

if __name__ == '__main__':
    main()
