#!/usr/bin/env python3
"""Turn raw new-brands dataset pages (SNAPDIR/raw-new/*.json) into SNAPDIR/raw/*.json + SNAPDIR/brands.json for select_window.py --top 3.
Page-URL brands: every item from that source URL is kept. Keyword-by-domain brands: keep only items whose link_url host matches one of the brand's domains;
page_id is rewritten to the brand's canonical page id (most common real page id among kept items when unknown) so select_window maps it to the slug;
page_name is rewritten to the brand name when the ad ran from a different (persona/regional) page; originals kept in _orig_page_id/_orig_page_name."""
import json,sys,os,glob,collections,re
from urllib.parse import urlparse
H=os.path.dirname(os.path.abspath(__file__)); snap=sys.argv[1]
cfg=json.load(open(f'{H}/new_brands_config.json'))['brands']; by_url={u:b for b in cfg for u in [b['url']]+b.get('extra_urls',[])}
items=[]
for f in sorted(glob.glob(f'{snap}/raw-new/*.json')):
    d=json.load(open(f)); items+= (d.get('items') if isinstance(d,dict) else d) or []
def links(x):
    s=x.get('snapshot') or {}; out=[s.get('link_url')]+[c.get('link_url') for c in (s.get('cards') or [])]
    return [u for u in out if u]
def host_ok(u,doms):
    h=(urlparse(u).hostname or '').lower()
    return any(h==d or h.endswith('.'+d) for d in doms)
kept=collections.defaultdict(list); stat=collections.defaultdict(collections.Counter); errs=[]
# page ids learned from domain-matched keyword items (so DCO ads whose link_url is null still map to the brand)
learned={}
for x in items:
    b=by_url.get(x.get('url'))
    if b and b['mode']=='keyword' and not x.get('error') and any(host_ok(u,b['domains']) for u in links(x)): learned[(b['slug'],str(x.get('page_id')))]=1
for x in items:
    if x.get('error'): errs.append({'url':x.get('url'),'error':x.get('error')}); continue
    b=by_url.get(x.get('url'))
    if not b: stat['_unmatched_source']['n']+=1; continue
    s=stat[b['slug']]; s['returned']+=1
    if b['mode']=='keyword':
        ls=links(x)
        if not any(host_ok(u,b['domains']) for u in ls) and (b['slug'],str(x.get('page_id'))) not in learned: s['contaminant_other_domain']+=1; continue
    kept[b['slug']].append(x)
brands=[]; out=[]
for b in cfg:
    sl=b['slug']; xs=kept.get(sl,[])
    pid=b['page_id']
    if not pid and xs: pid=collections.Counter(str(x.get('page_id')) for x in xs).most_common(1)[0][0]
    for x in xs:
        x=dict(x)
        if str(x.get('page_id'))!=str(pid):
            x['_orig_page_id']=str(x.get('page_id')); x['_orig_page_name']=x.get('page_name'); x['page_id']=str(pid); x['page_name']=b['name']
            if isinstance(x.get('snapshot'),dict): x['snapshot']=dict(x['snapshot'],page_name=b['name'],page_id=str(pid))
        out.append(x)
    stat[sl]['kept_domain_or_page']=len(xs); stat[sl]['page_id']=pid
    if xs: brands.append({'slug':sl,'page_id':str(pid),'url':b['url']})
os.makedirs(f'{snap}/raw',exist_ok=True)
json.dump({'items':out,'offset':0},open(f'{snap}/raw/new-brands-all.json','w'))
json.dump(brands,open(f'{snap}/brands.json','w'),indent=1)
json.dump({'per_brand':{k:dict(v) for k,v in stat.items()},'errors':errs},open(f'{snap}/prep-new-stats.json','w'),indent=1)
for b in cfg: print(b['slug'].ljust(18),dict(stat[b['slug']]))
print('errors',errs); print('items kept',len(out),'brands with items',len(brands))
