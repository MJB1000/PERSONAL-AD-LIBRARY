#!/usr/bin/env python3
"""Build the SEPARATE new-brands Apify call (Forbes 30u30 + Trendtrack BFCM brands) from new_brands_config.json.
Usage: python3 make_input_new.py SNAPDIR
Writes SNAPDIR/actor-call-new.json (call-actor payload; maxTotalChargeUsd from config, default 1.00).
The main run (make_input.py) skips these slugs. Keep waitSecs 0 and fetch the dataset in compact pages."""
import json,sys,os
H=os.path.dirname(os.path.abspath(__file__)); snap=sys.argv[1]; os.makedirs(snap,exist_ok=True)
cfg=json.load(open(f'{H}/new_brands_config.json')); base=json.load(open(f'{H}/capture_config.json'))
REMOVED=set(cfg.get('removed_brands',[]))|set(base.get('excluded_brand_slugs',[]))  # brands the owner removed: never re-add
cfg['brands']=[b for b in cfg['brands'] if b['slug'] not in REMOVED]
n=len(cfg['brands']); lim=cfg['limit_per_source']
inp=dict(base['actor_input_template']); inp['urls']=[{'url':u} for b in cfg['brands'] for u in [b['url']]+b.get('extra_urls',[])]
inp['limitPerSource']=lim; inp['count']=cfg.get('count_total') or n*cfg['count_per_source']; inp['scrapePageAds.period']=cfg['period']; inp['scrapePageAds.sortBy']=cfg['sort_by']; inp['scrapeAdDetails']=False
call={'actor':base['actor'],'input':inp,'waitSecs':0,'callOptions':{'maxTotalChargeUsd':cfg['max_charge_usd']}}
json.dump(call,open(f'{snap}/actor-call-new.json','w'),indent=1)
print(f"{n} sources ({sum(b['mode']=='page' for b in cfg['brands'])} page, {sum(b['mode']=='keyword' for b in cfg['brands'])} keyword), limitPerSource {lim}, count {inp['count']}, worst-case ${inp['count']*base['price_per_ad_usd']:.2f}, hard cap ${cfg['max_charge_usd']}")
