#!/usr/bin/env python3
"""Process Instagram posts shared to the viewer (and imported collections).

Two steps around ONE Apify call (run it with pipeline/apify_run.py, the Apify console/API, or an MCP integration):

  1) python3 process_ig_queue.py prepare [--max-posts 300] [--retry-failed]
       Reads _viewer/ig-queue.json + _viewer/ig-saves.json from R2 and imports-pending.json,
       picks posts not processed yet, writes runs/<stamp>/{pending.json, apify-input.json, plan.json}
       and prints the plan. Prints "NOTHING TO DO" (exit 0) when there is nothing new.
       Prints "STOP: ..." (exit 3) if R2 is at/over the 5.5 GB stop.

  2) Run the actor (pipeline/apify_run.py, Apify console/API or an MCP integration) with actor apify/instagram-scraper, input = apify-input.json,
     callOptions.maxTotalChargeUsd = plan.max_total_charge_usd (never above 3), waits for SUCCEEDED,
     then passes the run's signed dataset link (output.dataset, "https://api.apify.com/v2/datasets/<id>/items?signature=...").

  3) python3 process_ig_queue.py finish --run <runs/stamp dir> --items <signed dataset URL | items.json>
       [--apify-run <runId>] [--apify-cost <usd>] [--no-upload] [--workers 4]
       Downloads media (IG CDN links expire in a few days, so finish right after the scrape), uploads it
       to R2 under ig/<id>/, transcribes videos locally with faster-whisper (transcribe_new.py, free),
       then runs ig_extract.py (free, local: OCR of sampled frames with RapidOCR, brand / products / codes / CTA /
       links / account type / creative format, tags with the tag_ads.py vocabulary) and merges the records into
       _viewer/ig-saves.json (conditional put). --no-extract skips the extraction step.
       --no-upload: do everything locally (no R2 writes) and write runs/<stamp>/ig-saves.preview.json.

  python3 process_ig_queue.py backfill [--ids a,b] [--force] [--limit N] [--no-upload] [--from-file saves.json --out-dir DIR]
       Runs the extraction on records already in _viewer/ig-saves.json that have no (or an older) "extract" block,
       re-using local media or reading ig/ media from R2 (read-only), and merges ONLY the new fields back
       (conditional put). "prepare" also runs it automatically (max 100 posts) when it prints NOTHING TO DO.
       Optional manual corrections: <IG_STATE_DIR>/ig-overrides.json {"<id>": {"brand": "Name",
       "products": [..], "discount_codes": [..], "tags": {..}}} are applied on every extraction.

  python3 process_ig_queue.py status       counts in queue / saves / imports, R2 size, extraction_pending, with_brand.

Never touches _viewer/liked.json, _viewer/adrop-queue.json or _viewer/ig-queue.json (the storage helpers refuse).
"""
import argparse, glob, json, os, shutil, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ig_common import *  # noqa
import copy
import ig_extract

IMPORTS = os.path.join(STATE, 'imports-pending.json')
MASTER = os.path.join(STATE, 'saves-master.json')
MEDIA = os.path.join(STATE, 'media')
MAX_ATTEMPTS = 3

def empty_saves():
    return {'version': 1, 'note': 'Instagram saves processed by process_ig_queue.py. Keyed by queue id (usually the shortcode). Written only by the pipeline.', 'updated_at': None, 'items': {}}

def done_status(rec):
    if not rec: return False
    if rec.get('status') == 'ready': return True
    return rec.get('attempts', 0) >= MAX_ATTEMPTS

OVERRIDES = os.path.join(STATE, 'ig-overrides.json')   # optional bot-reviewed corrections {id: {brand, products, tags, discount_codes}}
EXTRACT_BUDGET_S = 40 * 60

def local_media(key):
    p = os.path.join(MEDIA, key)
    return p if os.path.exists(p) and os.path.getsize(p) > 0 else None

def fetch_media(key):
    """Local copy, else a read-only bucket fetch. Used by backfill."""
    p = local_media(key)
    if p: return p
    dst = os.path.join(MEDIA, key); os.makedirs(os.path.dirname(dst), exist_ok=True)
    try:
        r2_get_media(key, dst)
    except Exception:
        return None
    return dst if os.path.exists(dst) and os.path.getsize(dst) > 0 else None

def needs_extract(rec):
    return rec.get('status') == 'ready' and (rec.get('extract') or {}).get('version') != ig_extract.VERSION

def run_backfill(ids=None, force=False, limit=None, upload=True, from_file=None, out_dir=None):
    """Run extraction on records that already sit in ig-saves.json (or a local file) and merge only the new fields."""
    tmp = tempfile.mkdtemp(prefix='igb-')
    if from_file: saves = json.load(open(from_file)); etag = None
    else: saves, etag, _ = r2_get_json(SAVES_KEY, tmp); saves = saves or empty_saves()
    want = [r for r in saves.get('items', {}).values() if r.get('status') == 'ready' and (force or needs_extract(r)) and (not ids or r['id'] in ids)]
    want.sort(key=lambda r: r.get('processed_at') or '')
    if limit: want = want[:limit]
    if not want:
        print('BACKFILL: nothing to extract'); return 0
    print(f'BACKFILL: {len(want)} posts to extract', flush=True)
    overrides = load_json(OVERRIDES, {}); lex = ig_extract.Lex(ig_extract.load_lexicon())
    wd = os.path.join(out_dir or tmp, 'frames'); os.makedirs(wd, exist_ok=True)
    deadline = time.time() + EXTRACT_BUDGET_S; results = {}
    for i, rec in enumerate(want):
        if time.time() > deadline: print('time budget reached; run backfill again for the rest'); break
        try:
            fields = ig_extract.extract_record(rec, fetch_media, wd, lex=lex, overrides=overrides)
            fields = {k: v for k, v in fields.items() if k in ig_extract.FIELDS or k == 'hashtags'}
            results[rec['id']] = fields
        except Exception as e:
            print('  extract failed for', rec['id'], str(e)[:100])
        if i % 10 == 9: print(f'  extracted {i + 1}/{len(want)}', flush=True)
    if not results: return 0
    out_file = os.path.join(out_dir or tmp, 'ig-saves.backfilled.json' if from_file else 'ig-saves.json')
    for attempt in range(4):
        if not from_file and attempt > 0: saves, etag, _ = r2_get_json(SAVES_KEY, tmp); saves = saves or empty_saves()
        for qid, f in results.items():
            old = saves['items'].get(qid)
            if not old or old.get('status') != 'ready': continue
            if (old.get('tags') or {}).get('source') == 'reviewed': f = {**f, 'tags': old['tags']}
            saves['items'][qid] = {**old, **f}
        saves['updated_at'] = now_iso()
        save_json(out_file, saves)
        if from_file or not upload: break
        code = r2_put_saves(out_file, etag)
        if code == 0: save_json(MASTER, saves); break
        if code != 4: raise SystemExit('R2 put of ig-saves.json failed')
        print('412 on ig-saves.json, re-reading and merging again')
    else:
        raise SystemExit('could not write ig-saves.json after 4 tries')
    print(f'BACKFILL DONE: {len(results)} posts, with brand: {sum(1 for f in results.values() if f.get("brand"))}, out: {out_file}')
    return len(results)

def cmd_backfill(a):
    ids = set(x for x in (a.ids or '').split(',') if x)
    run_backfill(ids or None, a.force, a.limit, upload=not a.no_upload, from_file=a.from_file, out_dir=a.out_dir)

def cmd_prepare(a):
    os.makedirs(STATE, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix='igq-')
    size = r2_size()
    print(f"R2 now {size['bytes']/1e9:.3f} GB ({size['objects']} objects, ig/ {size['ig_bytes']/1e6:.1f} MB)")
    if size['bytes'] >= R2_STOP_BYTES:
        print(f'STOP: R2 is at {size["bytes"]/1e9:.2f} GB, at/over the {R2_STOP_BYTES/1e9:.1f} GB stop. Check with the library owner before adding media.')
        sys.exit(3)
    queue, _, _ = r2_get_json(QUEUE_KEY, tmp)
    saves, _, _ = r2_get_json(SAVES_KEY, tmp)
    saves = saves or empty_saves()
    items, hidden = queue_items(queue)
    imports = load_json(IMPORTS, {'items': []}).get('items', [])
    have = saves.get('items', {})
    pending, seen = [], set()
    by_code = {r.get('shortcode'): r['id'] for r in have.values() if r.get('status') == 'ready' and r.get('shortcode')}
    def want(qid):
        rec = have.get(qid)
        if a.retry_failed and rec and rec.get('status') != 'ready': return True
        return not done_status(rec)
    for it in sorted(items, key=lambda x: x.get('shared_at') or ''):
        qid = it['id']
        if qid in hidden or qid in seen or not want(qid): continue
        p = parse_ig_url(it['url'])
        if not p: continue
        if p['kind'] == 'share':
            r = resolve_share(p['url'])
            if not r:
                print(f'  could not resolve share link {it["url"]}; will retry next run'); continue
            p = r
        seen.add(qid)
        entry = {'id': qid, 'shortcode': p['shortcode'], 'url': p['url'], 'source': it.get('source') or 'share',
                 'collection': None, 'shared_at': it.get('shared_at')}
        twin = next((x for x in pending if x['shortcode'] == p['shortcode'] and not x.get('copy_from')), None)
        if twin: twin.setdefault('alias_ids', []).append(qid); continue          # same post queued twice: one scrape
        if p['shortcode'] in by_code and by_code[p['shortcode']] != qid: entry['copy_from'] = by_code[p['shortcode']]   # already scraped under another id
        pending.append(entry)
    for it in imports:
        qid = it['id']
        if qid in hidden or qid in seen or not want(qid): continue
        seen.add(qid)
        pending.append({'id': qid, 'shortcode': it['shortcode'], 'url': it['url'], 'source': 'import',
                        'collection': it.get('collection'), 'shared_at': it.get('added_at')})
    total = len(pending)
    cap = min(a.max_posts, int(APIFY_RUN_CAP_USD / APIFY_PRICE_PER_POST))
    pending = pending[:cap]
    if not pending:
        n_back = 0
        try: n_back = run_backfill(limit=100)
        except SystemExit: raise
        except Exception as e: print('backfill skipped:', str(e)[:120])
        print('NOTHING TO DO (queue empty or everything processed)' + (f'; extracted {n_back} saved posts' if n_back else '')); return
    stamp = time.strftime('%Y%m%d-%H%M%S')
    run = os.path.join(STATE, 'runs', stamp); os.makedirs(run, exist_ok=True)
    est = round(sum(1 for p in pending if not p.get('copy_from')) * APIFY_PRICE_PER_POST, 4)
    max_charge = round(min(APIFY_RUN_CAP_USD, max(0.05, est * 1.25 + 0.02)), 2)
    apify_input = {'directUrls': [p['url'] for p in pending if not p.get('copy_from')], 'resultsType': 'posts', 'resultsLimit': 1,
                   'addParentData': False}
    plan = {'run': run, 'posts': len(pending), 'left_for_next_run': total - len(pending), 'actor': APIFY_ACTOR,
            'est_cost_usd': est, 'max_total_charge_usd': max_charge, 'r2_bytes_before': size['bytes'],
            'created_at': now_iso()}
    save_json(os.path.join(run, 'pending.json'), pending)
    save_json(os.path.join(run, 'apify-input.json'), apify_input)
    save_json(os.path.join(run, 'plan.json'), plan)
    print(json.dumps(plan, indent=1))
    if not apify_input['directUrls']:
        print(f'NEXT: NO Apify call needed (every post is a copy of one already saved). Run: python3 process_ig_queue.py finish --run {run} --items none'); return
    print(f'NEXT: run Apify actor={APIFY_ACTOR} input=@{run}/apify-input.json callOptions.maxTotalChargeUsd={max_charge} memory=1024')

def load_items(src, run):
    if src in ('none', '-', ''): return []   # every pending post was a copy of an existing one: no Apify call was needed
    if src.startswith('https://'):
        u = src + ('&' if '?' in src else '?') + 'format=json&clean=1'
        dst = os.path.join(run, 'apify-items.json')
        req = urllib.request.Request(u, headers={'User-Agent': 'ad-archive-ig/1'})
        with urllib.request.urlopen(req, timeout=300) as r: data = r.read()
        open(dst, 'wb').write(data)
        return json.loads(data)
    return json.load(open(src))

def ensure_jpeg(path):
    with open(path, 'rb') as f: head = f.read(3)
    if head == b'\xff\xd8\xff': return
    tmp = path + '.conv.jpg'
    r = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', path, '-q:v', '3', tmp], capture_output=True)
    if r.returncode == 0 and os.path.exists(tmp): os.replace(tmp, path)
    else: raise ValueError('image is not JPEG and ffmpeg could not convert it')

def has_audio(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', path],
                       capture_output=True, text=True)
    return bool(r.stdout.strip())

def mux_audio(path, audio_url):
    """IG sometimes serves video and audio separately; mux them losslessly with ffmpeg."""
    try:
        a = path + '.audio'; download(audio_url, a, 30_000_000)
        out = path + '.mux.mp4'
        r = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', path, '-i', a, '-map', '0:v:0', '-map', '1:a:0',
                            '-c', 'copy', '-movflags', '+faststart', '-shortest', out], capture_output=True)
        os.remove(a)
        if r.returncode == 0 and has_audio(out): os.replace(out, path); return True
    except Exception:
        pass
    return False

def build_media(p, item, budget):
    """Download media for one post into MEDIA/ig/<id>/. Returns (slides, poster_key, files[(key,path)], notes)."""
    qid = p['id']; base = os.path.join(MEDIA, 'ig', qid); os.makedirs(base, exist_ok=True)
    files, slides, notes = [], [], []
    vi = ii = 0
    def get_img(url):
        nonlocal ii
        ii += 1; key = f'ig/{qid}/image-{ii}.jpg'; path = os.path.join(base, f'image-{ii}.jpg')
        download(url, path, 20_000_000); ensure_jpeg(path); files.append((key, path)); return key
    def get_vid(url):
        nonlocal vi
        vi += 1; key = f'ig/{qid}/video-{vi}.mp4'; path = os.path.join(base, f'video-{vi}.mp4')
        download(url, path, MAX_VIDEO_BYTES); files.append((key, path)); return key
    children = item.get('childPosts') or []
    parts = children[:10] if children else [item]
    for c in parts:
        try:
            if c.get('videoUrl'):
                # single video: its poster is poster.jpg (set below); carousel slides get their own thumb
                poster = get_img(c['displayUrl']) if (children and c.get('displayUrl')) else None
                if budget['left'] <= 0: raise ValueError('R2 stop reached')
                key = get_vid(c['videoUrl'])
                path = files[-1][1]
                if not has_audio(path):
                    if c.get('audioUrl') and mux_audio(path, c['audioUrl']): notes.append('audio muxed from audioUrl')
                    else: notes.append('video has no audio track in the scrape')
                slides.append({'type': 'video', 'src': key, 'poster': poster})
            elif c.get('displayUrl'):
                slides.append({'type': 'image', 'src': get_img(c['displayUrl'])})
        except Exception as e:
            notes.append(f'slide skipped: {e}')
            if c.get('displayUrl') and not any(s.get('poster') or s['type'] == 'image' for s in slides):
                try: slides.append({'type': 'image', 'src': get_img(c['displayUrl'])})
                except Exception: pass
    poster_key = None
    if item.get('displayUrl'):
        path = os.path.join(base, 'poster.jpg')
        try:
            download(item['displayUrl'], path, 20_000_000); ensure_jpeg(path)
            poster_key = f'ig/{qid}/poster.jpg'; files.append((poster_key, path))
        except Exception as e: notes.append(f'poster failed: {e}')
    for sl in slides:
        if sl['type'] == 'video' and not sl.get('poster'): sl['poster'] = poster_key
    return slides, poster_key, files, notes

def cmd_finish(a):
    run = os.path.abspath(a.run)
    pending = json.load(open(os.path.join(run, 'pending.json')))
    plan = json.load(open(os.path.join(run, 'plan.json')))
    items = load_items(a.items, run)
    by_code = {}
    for it in items:
        if not isinstance(it, dict) or it.get('error'): continue
        code = it.get('shortCode')
        if code: by_code[code] = it
        p = parse_ig_url(it.get('inputUrl') or '')
        if p and p.get('shortcode'): by_code.setdefault(p['shortcode'], it)
    print(f'{len(items)} Apify items for {len(pending)} posts')
    tmp = tempfile.mkdtemp(prefix='igf-')
    size = r2_size() if not a.no_upload else {'bytes': plan.get('r2_bytes_before', 0)}
    budget = {'left': R2_STOP_BYTES - size['bytes']}
    sys.path.insert(0, PIPELINE)
    import tag_ads
    recs, uploads, vids_for_tr = {}, [], []
    for p in pending:
        if p.get('copy_from'): continue   # handled after the loop
        it = by_code.get(p['shortcode'])
        rec = {'id': p['id'], 'shortcode': p['shortcode'], 'url': p['url'], 'source': p['source'],
               'collection': p.get('collection'), 'shared_at': p.get('shared_at'), 'processed_at': now_iso()}
        if not it:
            rec.update({'status': 'unavailable', 'error': 'Apify returned nothing (private, deleted or region-locked post)'})
            recs[p['id']] = rec; continue
        try:
            slides, poster, files, notes = build_media(p, it, budget)
        except Exception as e:
            rec.update({'status': 'failed', 'error': f'media: {e}'}); recs[p['id']] = rec; continue
        nbytes = sum(os.path.getsize(f) for _, f in files)
        if nbytes > budget['left']:
            rec.update({'status': 'failed', 'error': 'R2 stop reached (5.5 GB); media not uploaded'})
            recs[p['id']] = rec; continue
        budget['left'] -= nbytes
        uploads += files
        is_video = any(s['type'] == 'video' for s in slides)
        typ = 'carousel' if len(slides) > 1 else ('video' if is_video else 'image')
        rec.update({
            'status': 'ready', 'type': typ, 'product_type': it.get('productType'),
            'owner_username': it.get('ownerUsername'), 'owner_full_name': it.get('ownerFullName'),
            'caption': it.get('caption') or '', 'posted_at': it.get('timestamp'),
            'hashtags': it.get('hashtags') or [], 'paid_partnership': bool(it.get('paidPartnership')),
            'likes': it.get('likesCount') if (it.get('likesCount') or -1) >= 0 else None,
            'comments': it.get('commentsCount'), 'views': it.get('videoPlayCount') or it.get('videoViewCount'),
            'video_duration': it.get('videoDuration'),
            'music': ((it.get('musicInfo') or {}).get('song_name') or None),
            'mentions': [m.lstrip('@').lower() for m in (it.get('mentions') or [])],
            'tagged_users': [{'username': u.get('username'), 'full_name': u.get('full_name'), 'verified': bool(u.get('is_verified'))} for u in (it.get('taggedUsers') or []) if u.get('username')],
            'coauthors': [{'username': u.get('username'), 'full_name': u.get('full_name'), 'verified': bool(u.get('is_verified'))} for u in (it.get('coauthorProducers') or []) if u.get('username')],
            'location': it.get('locationName') or None,
            'poster': poster or next((s.get('poster') or s['src'] for s in slides if s.get('poster') or s['type'] == 'image'), None),
            'slides': slides, 'media_bytes': nbytes, 'notes': notes or None,
            'transcript': '', 'transcript_empty': None if not is_video else True, 'tags': None,
        })
        if is_video: vids_for_tr.append({'ad_id': p['id'], 'videos': [s['src'] for s in slides if s['type'] == 'video']})
        recs[p['id']] = rec
    # copy a record that already exists under another queue id (same post shared twice, e.g. share link + normal link)
    cur = None
    for p in pending:
        if not p.get('copy_from'): continue
        if cur is None and not a.no_upload: cur = r2_get_json(SAVES_KEY, tmp)[0] or empty_saves()
        base = recs.get(p['copy_from']) or (cur or load_json(MASTER, empty_saves())).get('items', {}).get(p['copy_from'])
        if base: recs[p['id']] = {**copy.deepcopy(base), 'id': p['id'], 'shared_at': p.get('shared_at') or base.get('shared_at'), 'attempts': 0}
    # transcripts (free, local)
    if vids_for_tr:
        ads_file = os.path.join(run, 'tr-input.json'); tr_out = os.path.join(run, 'transcripts.json')
        save_json(ads_file, vids_for_tr)
        cmd = [sys.executable, os.path.join(PIPELINE, 'transcribe_new.py'), '--ads', ads_file, '--out', tr_out,
               '--media-root', MEDIA, '--workers', str(a.workers)]
        print('transcribing', len(vids_for_tr), 'video posts ...', flush=True)
        r = subprocess.run(cmd, capture_output=True, text=True)
        open(os.path.join(run, 'transcribe.log'), 'w').write(r.stdout + r.stderr)
        trs = load_json(tr_out, {})
        if r.returncode != 0: print('WARN transcription failed; shipping without transcripts (see transcribe.log)')
        for qid, t in trs.items():
            if qid in recs:
                recs[qid]['transcript'] = t.get('text') or ''
                recs[qid]['transcript_empty'] = bool(t.get('empty'))
    for p in pending:       # alias ids (same post queued twice in one run) share the scraped record
        for al in p.get('alias_ids') or []:
            if p['id'] in recs: recs[al] = {**copy.deepcopy(recs[p['id']]), 'id': al, 'attempts': 0}
    # extraction (free, local): brand, products, OCR, offer/codes, CTA, links, account type, tags
    if not a.no_extract:
        overrides = load_json(OVERRIDES, {})
        lex = ig_extract.Lex(ig_extract.load_lexicon())
        deadline = time.time() + EXTRACT_BUDGET_S
        wd = os.path.join(run, 'frames'); os.makedirs(wd, exist_ok=True)
        todo = [r for r in recs.values() if r.get('status') == 'ready' and not (r.get('extract') or {}).get('version')]
        for i, rec in enumerate(todo):
            if time.time() > deadline:
                print(f'extraction time budget reached after {i} posts; the rest are picked up by "backfill"'); break
            try:
                rec.update(ig_extract.extract_record(rec, lambda k: local_media(k), wd, lex=lex, overrides=overrides))
            except Exception as e:
                rec.setdefault('notes', None); rec['notes'] = (rec['notes'] or []) + [f'extract: {str(e)[:120]}']
            if i % 10 == 9: print(f'  extracted {i + 1}/{len(todo)}', flush=True)
    for rec in recs.values():   # fall back to the plain rule tags if extraction did not run for this post
        if rec.get('status') == 'ready' and not rec.get('tags'):
            try:
                pseudo = {'headline': None, 'body': rec['caption'], 'description': None, 'cta': None,
                          'videos': [s_['src'] for s_ in rec['slides'] if s_['type'] == 'video']}
                tg = tag_ads.rule_tags(pseudo, {'text': rec['transcript']}); tag_ads.validate(tg); tg.pop('v', None); rec['tags'] = tg
            except Exception as e:
                rec['tags'] = None
    # upload media
    up_bytes = 0
    if not a.no_upload:
        for key, path in uploads:
            r2_put_media(key, path); up_bytes += os.path.getsize(path)
    # merge into saves (conditional put, retry on 412)
    out_file = os.path.join(run, 'ig-saves.preview.json' if a.no_upload else 'ig-saves.json')
    for attempt in range(4):
        if a.no_upload:
            saves, etag = load_json(MASTER, empty_saves()), None
        else:
            saves, etag, missing = r2_get_json(SAVES_KEY, tmp)
            saves = saves or empty_saves()
        for qid, rec in recs.items():
            old = saves['items'].get(qid) or {}
            if rec['status'] != 'ready':
                rec['attempts'] = old.get('attempts', 0) + 1
                if old.get('status') == 'ready': continue  # never downgrade a good record
            else:
                rec['attempts'] = old.get('attempts', 0) + 1
            if a.apify_run: rec['apify_run'] = a.apify_run
            saves['items'][qid] = rec
        saves['updated_at'] = now_iso()
        save_json(out_file, saves)
        if a.no_upload: break
        code = r2_put_saves(out_file, etag)
        if code == 0:
            save_json(MASTER, saves); break
        if code != 4: raise SystemExit('R2 put of ig-saves.json failed')
        print('412 on ig-saves.json, re-reading and merging again')
    else:
        raise SystemExit('could not write ig-saves.json after 4 tries')
    # imports that are done leave imports-pending.json
    if not a.no_upload:
        imp = load_json(IMPORTS, {'items': []})
        keep = [x for x in imp.get('items', []) if not done_status(saves['items'].get(x['id']))]
        if len(keep) != len(imp.get('items', [])):
            imp['items'] = keep; save_json(IMPORTS, imp)
    st = {}
    for rec in recs.values(): st[rec['status']] = st.get(rec['status'], 0) + 1
    n_tr = sum(1 for r in recs.values() if r.get('transcript')); n_vid = len(vids_for_tr)
    n_tag = sum(1 for r in recs.values() if r.get('tags'))
    summary = {'posts': len(recs), 'status': st, 'videos': n_vid, 'transcribed_with_speech': n_tr,
               'tagged': n_tag, 'extracted': sum(1 for r in recs.values() if (r.get('extract') or {}).get('version')),
               'with_brand': sum(1 for r in recs.values() if r.get('brand')), 'uploaded_mb': round(up_bytes / 1e6, 1),
               'r2_gb_after': None if a.no_upload else round(r2_size()['bytes'] / 1e9, 3),
               'apify_run': a.apify_run, 'apify_cost_usd': a.apify_cost, 'out': out_file}
    save_json(os.path.join(run, 'summary.json'), summary)
    print('DONE', json.dumps(summary))
    shutil.rmtree(tmp, ignore_errors=True)

def cmd_status(a):
    tmp = tempfile.mkdtemp(prefix='igs-')
    queue, _, _ = r2_get_json(QUEUE_KEY, tmp); saves, _, _ = r2_get_json(SAVES_KEY, tmp)
    items, hidden = queue_items(queue); have = (saves or {}).get('items', {})
    imp = load_json(IMPORTS, {'items': []}).get('items', [])
    st = {}
    for r in have.values(): st[r.get('status')] = st.get(r.get('status'), 0) + 1
    print(json.dumps({'queue': len(items), 'hidden': len(hidden), 'imports_pending': len(imp),
                      'saves': len(have), 'saves_by_status': st, 'extraction_pending': sum(1 for r in have.values() if needs_extract(r)), 'with_brand': sum(1 for r in have.values() if r.get('brand')),
                      'unprocessed_queue': sum(1 for i in items if i['id'] not in hidden and not done_status(have.get(i['id']))),
                      'r2': r2_size()}, indent=1))

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('prepare'); p.add_argument('--max-posts', type=int, default=300); p.add_argument('--retry-failed', action='store_true')
    f = sub.add_parser('finish'); f.add_argument('--run', required=True); f.add_argument('--items', required=True)
    f.add_argument('--apify-run'); f.add_argument('--apify-cost', type=float); f.add_argument('--no-upload', action='store_true')
    f.add_argument('--workers', type=int, default=4); f.add_argument('--no-extract', action='store_true')
    b = sub.add_parser('backfill'); b.add_argument('--ids'); b.add_argument('--force', action='store_true'); b.add_argument('--limit', type=int)
    b.add_argument('--no-upload', action='store_true'); b.add_argument('--from-file'); b.add_argument('--out-dir')
    sub.add_parser('status')
    a = ap.parse_args()
    {'prepare': cmd_prepare, 'finish': cmd_finish, 'status': cmd_status, 'backfill': cmd_backfill}[a.cmd](a)

if __name__ == '__main__':
    main()
