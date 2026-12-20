#!/usr/bin/env python3
"""Turn a curious_coder/facebook-ads-library-scraper dataset into viewer-ready ads + media.

Usage:
  python3 process_capture.py SNAPDIR --window-days 4 [--cap 60] [--asof 2026-10-25]
SNAPDIR must contain:
  raw/*.json                      dataset pages (lists of items, or {"items":[...]} from get-dataset-items)
  brands.json                     [{"slug","page_id","url"}]   (written by make_input.py)
  backups/viewer-ads.before.json  current main public/data/ads.json
  viewer-state/removed-ads.json, viewer-state/downvoted.json   (python3 pipeline/r2_store.py viewer-state SNAPDIR/viewer-state)
Writes: ads-viewer-shape.json, ads-normalized.json, _media_stats.json, upload-allowlist.json, media/<slug>/<ad_id>/{poster.jpg,video.mp4}
and copies poster/video into the local media tree (VIEWER_MEDIA_DIR)/... so upload.mjs (ONLY_BRAND + ONLY_ADS) can push them.

Rules: keep ads whose START date >= asof - window_days (the actor's period filter is by delivery, so old
still-running ads come back and are dropped here); page_id must match the brand; skip ad ids in ads.json,
removed-ads.json, downvoted.json; ENGLISH ONLY: drop ads whose main copy (body/headline/description) is clearly
not English (langfilter.py, lingua; dropped before any media download/upload; listed in _media_stats.json non_english); skip ads whose poster bytes equal an existing catalog poster on disk (cheap exact dedupe);
newest first, max CAP new ads per brand.
"""
import json, os, sys, glob, shutil, subprocess, datetime, hashlib, argparse, collections
# English-only filter (since 2026-10-29): needs lingua-language-detector from pipeline/.venv
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from langfilter import classify as lang_classify
except ImportError:
    _venv_py = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.venv/bin/python')
    if os.path.exists(_venv_py) and os.path.realpath(sys.prefix) != os.path.realpath(os.path.dirname(os.path.dirname(_venv_py))):
        os.execv(_venv_py, [_venv_py, *sys.argv])
    sys.exit('lingua-language-detector missing: python3 -m venv pipeline/.venv && pipeline/.venv/bin/pip install lingua-language-detector')
from concurrent.futures import ThreadPoolExecutor
ap=argparse.ArgumentParser(); ap.add_argument('snap'); ap.add_argument('--window-days',type=int,default=4)
ap.add_argument('--cap',type=int,default=60); ap.add_argument('--asof',default=None); ap.add_argument('--no-media',action='store_true')
A=ap.parse_args(); HERE=os.path.abspath(A.snap); LANE='creative-swipe'
asof=datetime.date.fromisoformat(A.asof) if A.asof else datetime.date.today()
WINDOW_START=(asof-datetime.timedelta(days=A.window_days)).isoformat()
import paths
VIEWER_MEDIA=paths.VIEWER_MEDIA_DIR
brands=json.load(open(f'{HERE}/brands.json')); pid2slug={b['page_id']:b['slug'] for b in brands}
base=json.load(open(f'{HERE}/backups/viewer-ads.before.json')); catalog={str(x['ad_id']) for x in base}
rm=json.load(open(f'{HERE}/viewer-state/removed-ads.json')); dv=json.load(open(f'{HERE}/viewer-state/downvoted.json'))
blocked={str(x['ad_id']) for x in rm.get('removed',[])}|{str(x['ad_id']) for x in dv.get('downvoted',[])}
# exact-duplicate poster hashes of existing catalog ads still on disk (removed ads' posters included -> purged creatives stay out)
known_hash={}
for a in base:
    p=f"{VIEWER_MEDIA}/{a['brand_slug']}/{a['ad_id']}/poster.jpg"
    if os.path.exists(p): known_hash[hashlib.sha1(open(p,'rb').read()).hexdigest()]=f"{a['brand_slug']}/{a['ad_id']}"
items=[]
for f in sorted(glob.glob(f'{HERE}/raw/*.json')):
    d=json.load(open(f)); items+=d['items'] if isinstance(d,dict) else d
seen=set(); uniq=[]
for x in items:
    aid=str(x.get('ad_archive_id') or '')
    if aid and aid not in seen: seen.add(aid); uniq.append(x)
def nz(v): return None if v is None or (isinstance(v,str) and not v.strip()) else v
def add(l,u):
    if u and isinstance(u,str) and u not in l: l.append(u)
import re
def _get(url,path):
    r=subprocess.run(['curl','-sSL','--fail','--retry','1','--connect-timeout','8','-m','180','-A','Mozilla/5.0','-o',path,url],capture_output=True)
    ok=r.returncode==0 and os.path.exists(path) and os.path.getsize(path)>0
    if not ok and os.path.exists(path): os.remove(path)
    return ok
def dl(url,path):
    if os.path.exists(path) and os.path.getsize(path)>0: return True
    if _get(url,path): return True
    # the actor's proxies return regional CDN hosts (e.g. scontent-gru1-1.xx.fbcdn.net) that may not resolve here;
    # the signed path also works on the generic host
    m=re.match(r'https://([^/]+\.fbcdn\.net)/',url)
    if m:
        h=m.group(1); alt='video.xx.fbcdn.net' if h.startswith('video') else 'scontent.xx.fbcdn.net'
        if h!=alt and _get(url.replace(h,alt,1),path): return True
    return False
filt={b['slug']:collections.Counter() for b in brands}; per=collections.defaultdict(list); non_english=[]
for x in uniq:
    slug=pid2slug.get(str(x.get('page_id')))
    if not slug: continue
    c=filt[slug]; c['returned']+=1
    sd=datetime.datetime.fromtimestamp(x['start_date'],datetime.UTC).date().isoformat()
    aid=str(x['ad_archive_id'])
    if sd<WINDOW_START: c['older_than_window']+=1; continue
    if aid in catalog: c['already_in_catalog']+=1; continue
    if aid in blocked: c['removed_or_downvoted']+=1; continue
    # English only: drop ads whose main copy is clearly another language, BEFORE any download/upload
    sn=x.get('snapshot') or {}; b0=sn.get('body'); b0=b0.get('text') if isinstance(b0,dict) else b0
    cards=sn.get('cards') or []
    if (not b0 or '{{' in str(b0)) and cards: b0=cards[0].get('body') or b0
    lc=lang_classify({'body':b0,'headline':sn.get('title') or (cards[0].get('title') if cards else None),'description':sn.get('link_description')})
    if lc['decision']=='non_english':
        c['non_english']+=1; non_english.append({'brand':slug,'id':aid,'language':lc['lang'],'snippet':' '.join(lc['text'].split())[:160]}); continue
    if lc['decision']=='borderline_keep': c['language_borderline_kept']+=1
    per[slug].append(x)
norm=[]
for slug,lst in per.items():
    lst.sort(key=lambda x:(-x['start_date'],str(x['ad_archive_id'])))
    filt[slug]['eligible']=len(lst); filt[slug]['dropped_over_cap']=max(0,len(lst)-A.cap)
    for x in lst[:A.cap]:
        s=x['snapshot']; aid=str(x['ad_archive_id']); posters=[]; videos=[]
        for im in s.get('images') or []: add(posters, im.get('original_image_url') or im.get('resized_image_url'))
        for v in s.get('videos') or []: add(posters, v.get('video_preview_image_url')); add(videos, v.get('video_hd_url') or v.get('video_sd_url'))
        for cd in s.get('cards') or []:
            add(posters, cd.get('original_image_url') or cd.get('resized_image_url') or cd.get('video_preview_image_url')); add(videos, cd.get('video_hd_url') or cd.get('video_sd_url'))
        body=(s.get('body') or {}).get('text') if isinstance(s.get('body'),dict) else s.get('body')
        iw=x.get('impressions_with_index') or {}
        norm.append({'lane':LANE,'brand_slug':slug,'page_name':x.get('page_name') or s.get('page_name'),'page_id':str(x.get('page_id')),
          'ad_id':aid,'headline':nz(s.get('title')),'body':nz(body),'description':nz(s.get('link_description')),'caption':nz(s.get('caption')),
          'cta':nz(s.get('cta_text')),'cta_type':nz(s.get('cta_type')),'is_active':x.get('is_active'),
          'start_date':(x.get('start_date_formatted') or '')[:10] or None,'end_date':(x.get('end_date_formatted') or '')[:10] or None,
          'ads_library_link':f'https://www.facebook.com/ads/library/?id={aid}','link_url':nz(s.get('link_url')),'display_format':s.get('display_format'),
          'posters':[],'has_video':False,'videos':[],'impressions_text':iw.get('impressions_text'),
          'impressions_index':None if iw.get('impressions_index') in (None,-1) else iw.get('impressions_index'),
          'input_url':x.get('url'),'raw_poster_urls':posters,'raw_video_urls':videos})
fails=[]; dupes=[]
def media(n):
    slug=n['brand_slug']; aid=n['ad_id']; d=f'{HERE}/media/{slug}/{aid}'; os.makedirs(d,exist_ok=True); out=[]
    for i,u in enumerate(n['raw_poster_urls']):
        if dl(u,f'{d}/poster_src_{i}.jpg'):
            shutil.copyfile(f'{d}/poster_src_{i}.jpg',f'{d}/poster.jpg'); n['posters']=[f'media/{slug}/{aid}/poster.jpg']; break
        out.append({'brand':slug,'ad_id':aid,'kind':'image','index':i})
    for i,u in enumerate(n['raw_video_urls']):
        if dl(u,f'{d}/video_{i}.mp4'):
            shutil.copyfile(f'{d}/video_{i}.mp4',f'{d}/video.mp4'); n['videos']=[f'media/{slug}/{aid}/video.mp4']; n['has_video']=True; break
        out.append({'brand':slug,'ad_id':aid,'kind':'video','index':i})
    return out
if not A.no_media:
    with ThreadPoolExecutor(6) as ex:
        for r in ex.map(media,norm): fails+=r
    keep=[]; newhash={}
    for n in norm:
        p=f"{HERE}/media/{n['brand_slug']}/{n['ad_id']}/poster.jpg"
        if not n['posters']: fails.append({'brand':n['brand_slug'],'ad_id':n['ad_id'],'kind':'no_poster_dropped'}); continue
        h=hashlib.sha1(open(p,'rb').read()).hexdigest()
        if h in known_hash and not n['has_video']:
            dupes.append({'ad_id':n['ad_id'],'brand':n['brand_slug'],'same_poster_as':known_hash[h]}); filt[n['brand_slug']]['exact_dup_of_existing']+=1; continue
        keep.append(n)
    norm=keep
    for n in norm:
        dst=f"{VIEWER_MEDIA}/{n['brand_slug']}/{n['ad_id']}"; os.makedirs(dst,exist_ok=True)
        for fn in ('poster.jpg','video.mp4'):
            src=f"{HERE}/media/{n['brand_slug']}/{n['ad_id']}/{fn}"
            if os.path.exists(src): shutil.copyfile(src,f'{dst}/{fn}')
VK=['lane','brand_slug','page_name','page_id','ad_id','headline','body','description','caption','cta','cta_type','is_active','start_date','end_date','ads_library_link','link_url','display_format','posters','has_video','videos','impressions_text','impressions_index']
json.dump(norm,open(f'{HERE}/ads-normalized.json','w'),ensure_ascii=False,indent=1)
json.dump([{k:n[k] for k in VK} for n in norm],open(f'{HERE}/ads-viewer-shape.json','w'),ensure_ascii=False,indent=1)
json.dump([f"{n['brand_slug']}/{n['ad_id']}" for n in norm],open(f'{HERE}/upload-allowlist.json','w'))
kept=collections.Counter(n['brand_slug'] for n in norm)
for s in filt: filt[s]['kept']=kept[s]
json.dump({'window_start':WINDOW_START,'asof':asof.isoformat(),'cap':A.cap,'items_in_dataset':len(uniq),'filter':filt,'exact_dupes':dupes,'non_english':non_english,'fails':fails},open(f'{HERE}/_media_stats.json','w'),indent=1)
for s,c in filt.items(): print(s,dict(c))
print('new ads',len(norm),'window_start',WINDOW_START,'fails',len(fails),'dupes',len(dupes))
