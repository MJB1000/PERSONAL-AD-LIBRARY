#!/usr/bin/env python3
"""Pick each brand's TOP N LONGEST-RUNNING ads from a curious_coder capture (since 2026-11-10).

Usage:
  pipeline/.venv/bin/python select_longest.py SNAPDIR [--top 10] [--extra-raw DIR ...] [--asof YYYY-MM-DD] [--keep keep-set.json]
SNAPDIR needs: raw/*.json, brands.json, backups/viewer-ads.before.json (catalog the new ads join),
  viewer-state/removed-ads.json + downvoted.json.  --keep: JSON {"keep":["brand/ad_id",...]} of catalog ads that stay
  (liked); only those catalog ads are treated as "already in the viewer" (others are being wiped and may be re-picked).
Rules:
  * page_id must map to an approved brand (brands.json); English only (langfilter, before any download).
  * skip ad ids in removed-ads.json / downvoted.json, and ids already kept.
  * running days = start_date -> end_date if inactive, else -> asof (today). Rank longest first (ties: older start, id).
  * one ad per creative: skip an ad whose brand+normalised (headline, body) matches a kept/picked ad
    (DCO '{{...}}' or empty copy does not count as text), or whose poster bytes / video bytes match, or whose
    poster dHash is within 6 bits of a kept/picked poster (size/crop variants).
  * kept (liked) ads compete in the ranking: if a liked ad (or a duplicate of one) would be in the top N it takes
    that slot but is NOT added again.  Media is downloaded lazily, only for candidates being considered.
Writes: ads-viewer-shape.json, ads-normalized.json, upload-allowlist.json, _media_stats.json, media/<slug>/<id>/...,
and copies media into the local media tree (VIEWER_MEDIA_DIR) for upload.mjs (ONLY_BRAND + ONLY_ADS).
"""
import json, os, sys, glob, shutil, subprocess, datetime, hashlib, argparse, collections, re
import paths
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from langfilter import classify as lang_classify
    from PIL import Image
except ImportError:
    _venv_py = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.venv/bin/python')
    if os.path.exists(_venv_py) and os.path.realpath(sys.prefix) != os.path.realpath(os.path.dirname(os.path.dirname(_venv_py))):
        os.execv(_venv_py, [_venv_py, *sys.argv])
    sys.exit('need pipeline/.venv with lingua-language-detector + pillow')
ap=argparse.ArgumentParser(); ap.add_argument('snap'); ap.add_argument('--top',type=int,default=10)
ap.add_argument('--extra-raw',nargs='*',default=[]); ap.add_argument('--asof',default=None); ap.add_argument('--keep',default=None)
ap.add_argument('--dhash-bits',type=int,default=6); ap.add_argument('--cutoff',default='2026-11-06')
A=ap.parse_args(); HERE=os.path.abspath(A.snap); LANE='creative-swipe'; VIEWER_MEDIA=paths.VIEWER_MEDIA_DIR
CUTOFF=A.cutoff
asof=datetime.date.fromisoformat(A.asof) if A.asof else datetime.date.today()
brands=json.load(open(f'{HERE}/brands.json')); pid2slug={b['page_id']:b['slug'] for b in brands}
base=json.load(open(f'{HERE}/backups/viewer-ads.before.json'))
keepset=set(json.load(open(A.keep))['keep']) if A.keep else {f"{a['brand_slug']}/{a['ad_id']}" for a in base}
kept_ads=[a for a in base if f"{a['brand_slug']}/{a['ad_id']}" in keepset]; kept_ids={a['ad_id'] for a in kept_ads}
rm=json.load(open(f'{HERE}/viewer-state/removed-ads.json')); dv=json.load(open(f'{HERE}/viewer-state/downvoted.json'))
blocked={str(x['ad_id']) for x in rm.get('removed',[])}|{str(x['ad_id']) for x in dv.get('downvoted',[])}
def norm_text(h,b):
    t=' '.join(str(x or '') for x in (h,b)); 
    if '{{' in t: return None
    t=re.sub(r'\s+',' ',re.sub(r'[^\w\s]','',t.lower())).strip()
    return t if len(t)>=12 else None
def sha(p): return hashlib.sha1(open(p,'rb').read()).hexdigest() if p and os.path.exists(p) else None
def dhash(p):
    try:
        im=Image.open(p).convert('L').resize((9,8)); px=list(im.getdata())
        return sum(1<<i for i in range(64) if px[(i//8)*9+i%8]>px[(i//8)*9+i%8+1])
    except Exception: return None
def ham(a,b): return bin(a^b).count('1')
def days_running(sd,ed,active):
    s=datetime.date.fromisoformat(sd[:10]); e=asof if active or not ed else min(asof,datetime.date.fromisoformat(ed[:10]))
    return (e-s).days
# per-brand fingerprints of kept (liked) ads
fp=collections.defaultdict(lambda:{'text':{},'sha':{},'dh':[]})
def add_fp(slug,aid,text,shas,dh):
    f=fp[slug]
    if text: f['text'].setdefault(text,aid)
    for s in shas:
        if s: f['sha'].setdefault(s,aid)
    if dh is not None: f['dh'].append((dh,aid))
def match_fp(slug,text,shas,dh):
    f=fp[slug]
    if text and text in f['text']: return 'same_copy',f['text'][text]
    for s in shas:
        if s and s in f['sha']: return 'same_media_bytes',f['sha'][s]
    if dh is not None:
        for d,aid in f['dh']:
            if ham(d,dh)<=A.dhash_bits: return 'similar_poster',aid
    return None
for a in kept_ads:
    d=f"{VIEWER_MEDIA}/{a['brand_slug']}/{a['ad_id']}"
    add_fp(a['brand_slug'],a['ad_id'],norm_text(a.get('headline'),a.get('body')),[sha(f'{d}/poster.jpg'),sha(f'{d}/video.mp4')],dhash(f'{d}/poster.jpg') if os.path.exists(f'{d}/poster.jpg') else None)
items=[]
for d in [f'{HERE}/raw',*A.extra_raw]:
    for f in sorted(glob.glob(f'{d}/*.json')):
        x=json.load(open(f)); items+=x['items'] if isinstance(x,dict) else x
seen={}; 
for x in items:  # prefer the freshest copy (main raw dir first)
    aid=str(x.get('ad_archive_id') or '')
    if aid and aid not in seen: seen[aid]=x
def nz(v): return None if v is None or (isinstance(v,str) and not v.strip()) else v
def addu(l,u):
    if u and isinstance(u,str) and u not in l: l.append(u)
def _get(url,path):
    r=subprocess.run(['curl','-sSL','--fail','--retry','1','--connect-timeout','8','-m','180','-A','Mozilla/5.0','-o',path,url],capture_output=True)
    ok=r.returncode==0 and os.path.exists(path) and os.path.getsize(path)>0
    if not ok and os.path.exists(path): os.remove(path)
    return ok
def dl(url,path):
    if os.path.exists(path) and os.path.getsize(path)>0: return True
    if _get(url,path): return True
    m=re.match(r'https://([^/]+\.fbcdn\.net)/',url)
    if m:
        h=m.group(1); alt='video.xx.fbcdn.net' if h.startswith('video') else 'scontent.xx.fbcdn.net'
        if h!=alt and _get(url.replace(h,alt,1),path): return True
    return False
filt={b['slug']:collections.Counter() for b in brands}; cands=collections.defaultdict(list); non_english=[]
for aid,x in seen.items():
    slug=pid2slug.get(str(x.get('page_id')))
    if not slug: continue
    c=filt[slug]; c['returned']+=1
    if aid in blocked: c['removed_or_downvoted']+=1; continue
    sn=x.get('snapshot') or {}; b0=sn.get('body'); b0=b0.get('text') if isinstance(b0,dict) else b0
    cards=sn.get('cards') or []
    if (not b0 or '{{' in str(b0)) and cards: b0=cards[0].get('body') or b0
    lc=lang_classify({'body':b0,'headline':sn.get('title') or (cards[0].get('title') if cards else None),'description':sn.get('link_description')})
    if lc['decision']=='non_english':
        c['non_english']+=1; non_english.append({'brand':slug,'id':aid,'language':lc['lang'],'snippet':' '.join(lc['text'].split())[:160]}); continue
    sd=(x.get('start_date_formatted') or '')[:10] or datetime.datetime.fromtimestamp(x['start_date'],datetime.UTC).date().isoformat()
    ed=(x.get('end_date_formatted') or '')[:10] or None
    x['_order']=x.get('_order',0); x['_days']=days_running(sd,ed,bool(x.get('is_active'))); x['_sd']=sd; x['_ed']=ed
    cands[slug].append(x)
def normalize(x,slug):
    s=x['snapshot']; aid=str(x['ad_archive_id']); posters=[]; videos=[]
    for im in s.get('images') or []: addu(posters, im.get('original_image_url') or im.get('resized_image_url'))
    for v in s.get('videos') or []: addu(posters, v.get('video_preview_image_url')); addu(videos, v.get('video_hd_url') or v.get('video_sd_url'))
    for cd in s.get('cards') or []:
        addu(posters, cd.get('original_image_url') or cd.get('resized_image_url') or cd.get('video_preview_image_url')); addu(videos, cd.get('video_hd_url') or cd.get('video_sd_url'))
    body=(s.get('body') or {}).get('text') if isinstance(s.get('body'),dict) else s.get('body')
    cards=s.get('cards') or []
    if (not body or '{{' in str(body)) and cards and cards[0].get('body'): body=cards[0].get('body')
    title=s.get('title') if s.get('title') and '{{' not in str(s.get('title')) else (cards[0].get('title') if cards else s.get('title'))
    iw=x.get('impressions_with_index') or {}
    return {'lane':LANE,'brand_slug':slug,'page_name':x.get('page_name') or s.get('page_name'),'page_id':str(x.get('page_id')),
      'ad_id':aid,'headline':nz(title),'body':nz(body),'description':nz(s.get('link_description')),'caption':nz(s.get('caption')),
      'cta':nz(s.get('cta_text')),'cta_type':nz(s.get('cta_type')),'is_active':x.get('is_active'),
      'start_date':x['_sd'],'end_date':x['_ed'],
      'ads_library_link':f'https://www.facebook.com/ads/library/?id={aid}','link_url':nz(s.get('link_url')),'display_format':s.get('display_format'),
      'posters':[],'has_video':False,'videos':[],'impressions_text':iw.get('impressions_text'),
      'impressions_index':None if iw.get('impressions_index') in (None,-1) else iw.get('impressions_index'),
      'running_days':x['_days'],'input_url':x.get('url'),'raw_poster_urls':posters,'raw_video_urls':videos}
def media(n):
    slug=n['brand_slug']; aid=n['ad_id']; d=f'{HERE}/media/{slug}/{aid}'; os.makedirs(d,exist_ok=True)
    for i,u in enumerate(n['raw_poster_urls']):
        if dl(u,f'{d}/poster_src_{i}.jpg'):
            shutil.copyfile(f'{d}/poster_src_{i}.jpg',f'{d}/poster.jpg'); n['posters']=[f'media/{slug}/{aid}/poster.jpg']; break
    for i,u in enumerate(n['raw_video_urls']):
        if dl(u,f'{d}/video_{i}.mp4'):
            shutil.copyfile(f'{d}/video_{i}.mp4',f'{d}/video.mp4'); n['videos']=[f'media/{slug}/{aid}/video.mp4']; n['has_video']=True; break
    return d
picked=[]; dupes=[]; liked_slots=collections.defaultdict(list); fails=[]
for slug in [b['slug'] for b in brands]:
    lst=sorted([x for x in cands.get(slug,[]) if x['_sd']>=CUTOFF],key=lambda x:(x['_order'],str(x['ad_archive_id'])))  # impressions order (actor position), new since cutoff only
    c=filt[slug]; c['eligible']=len(lst); slots=0
    for x in lst:
        if slots>=A.top: break
        aid=str(x['ad_archive_id'])
        if aid in kept_ids: continue
        if aid in kept_ids: liked_slots[slug].append({'ad_id':aid,'days':x['_days'],'reason':'liked'}); slots+=1; c['liked_in_top']+=1; continue
        n=normalize(x,slug); text=norm_text(n['headline'],n['body'])
        m=match_fp(slug,text,[],None)
        if m:
            dupes.append({'brand':slug,'ad_id':aid,'days':x['_days'],'why':m[0],'dup_of':m[1]}); c['dup_'+m[0]]+=1
            continue
        d=media(n)
        if not n['posters']: fails.append({'brand':slug,'ad_id':aid,'kind':'no_poster'}); c['no_poster']+=1; continue
        shas=[sha(f'{d}/poster.jpg')]+([sha(f'{d}/video.mp4')] if n['has_video'] else [])
        dh=dhash(f'{d}/poster.jpg')
        m=match_fp(slug,None,shas,dh)
        if m:
            dupes.append({'brand':slug,'ad_id':aid,'days':x['_days'],'why':m[0],'dup_of':m[1]}); c['dup_'+m[0]]+=1; continue
        add_fp(slug,aid,text,shas,dh); picked.append(n); slots+=1
    c['picked_new']=sum(1 for n in picked if n['brand_slug']==slug); c['slots_filled']=slots
for n in picked:
    dst=f"{VIEWER_MEDIA}/{n['brand_slug']}/{n['ad_id']}"; os.makedirs(dst,exist_ok=True)
    for fn in ('poster.jpg','video.mp4'):
        src=f"{HERE}/media/{n['brand_slug']}/{n['ad_id']}/{fn}"
        if os.path.exists(src): shutil.copyfile(src,f'{dst}/{fn}')
VK=['lane','brand_slug','page_name','page_id','ad_id','headline','body','description','caption','cta','cta_type','is_active','start_date','end_date','ads_library_link','link_url','display_format','posters','has_video','videos','impressions_text','impressions_index']
json.dump(picked,open(f'{HERE}/ads-normalized.json','w'),ensure_ascii=False,indent=1)
json.dump([{k:n[k] for k in VK} for n in picked],open(f'{HERE}/ads-viewer-shape.json','w'),ensure_ascii=False,indent=1)
# allowlist ordered longest-running first so a partial upload keeps the best ones
json.dump([f"{n['brand_slug']}/{n['ad_id']}" for n in sorted(picked,key=lambda n:-n['running_days'])],open(f'{HERE}/upload-allowlist.json','w'))
sizes={f"{n['brand_slug']}/{n['ad_id']}":sum(os.path.getsize(f"{HERE}/media/{n['brand_slug']}/{n['ad_id']}/{fn}") for fn in ('poster.jpg','video.mp4') if os.path.exists(f"{HERE}/media/{n['brand_slug']}/{n['ad_id']}/{fn}")) for n in picked}
json.dump({'asof':asof.isoformat(),'top':A.top,'items_in_dataset':len(seen),'filter':filt,'liked_in_top':liked_slots,'dupes':dupes,'non_english':non_english,'fails':fails,
  'picked':[{'id':f"{n['brand_slug']}/{n['ad_id']}",'days':n['running_days'],'start':n['start_date'],'active':n['is_active'],'bytes':sizes[f"{n['brand_slug']}/{n['ad_id']}"]} for n in picked],
  'new_media_bytes':sum(sizes.values()),'mode':'longest_running_top_n'},open(f'{HERE}/_media_stats.json','w'),indent=1)
for s,c in filt.items(): print(s,dict(c))
print('picked',len(picked),'bytes',sum(sizes.values()),'dupes',len(dupes),'fails',len(fails))
