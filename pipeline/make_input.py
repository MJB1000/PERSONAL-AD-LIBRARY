#!/usr/bin/env python3
"""Build brands.json + the batched actor inputs for a capture run.
Usage: python3 make_input.py SNAPDIR [--seed path/to/brands-seed.json] [--limit-per-source 80] [--period last7d]
Approved brands = seed brands minus EXCLUDED_SLUGS (food/snack/FMCG brands excluded by policy).
Jones Road's Page URL is omitted from the main batch (it returns 0 ads). A separate
actor-call-jones-road.json uses the keyword URL and is later filtered to page_id 107371600800343.
Since 2026-11-26 the default is period=last7d and sortBy=most_recent (see capture_config.json).
"""
import json, sys, argparse, os
EXCLUDED_SLUGS={'becks-broth','funday-natural-sweets','boostcous','moonbrew','circ-foods','dash-dog-food','snack-buddies','nobiggie',
 'sunshine-buns','wasted-aps','yumkies','washwise','toss','dear-biology','clean-matter','goldie','dippi','sourmilk','tuff-pops','hustard'}
REMOVED_BY_OWNER={'muscle-nation','salt-lab','memobottle','fxd','cider','callie'}  # kincrome/muscle-nation removed 2026-10-22; salt-lab/memobottle removed 2026-11-01. Kincrome was later re-added; Muscle Nation stays out. fxd/cider/callie removed 2026-12-16 (never re-add).
REJECTED_NAMES={'4WD Supacentre','Steel Blue','The Oodie'}  # never in the seed; never capture
JR_SLUG='jones-road'
JR_PAGE_ID='107371600800343'
ap=argparse.ArgumentParser(); ap.add_argument('snap'); ap.add_argument('--seed',default=None)
ap.add_argument('--limit-per-source',type=int,default=80)
ap.add_argument('--period',default='last7d')  # start-window pulls since 2026-11-26; pass '' to omit period
A=ap.parse_args(); os.makedirs(A.snap,exist_ok=True)
cfg=json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'capture_config.json')))
seed=json.load(open(A.seed or f'{A.snap}/backups/viewer-brands-seed.before.json'))
NEWB=set(); 
try: NEWB={b['slug'] for b in json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'new_brands_config.json')))['brands']}  # handled by the separate new-brands call (make_input_new.py)
except Exception: pass
brands=[{'slug':b['slug'],'page_id':str(b['page_id']),'url':b['meta_page_url']} for b in seed['brands']
        if b['slug'] not in NEWB and b['slug'] not in EXCLUDED_SLUGS and b['slug'] not in REMOVED_BY_OWNER and b['slug'] not in set(cfg.get('excluded_brand_slugs',[])) and b['name'] not in REJECTED_NAMES and b.get('page_id') and b.get('meta_page_url')]
json.dump(brands,open(f'{A.snap}/brands.json','w'),indent=1)
main_brands=[b for b in brands if b['slug']!=JR_SLUG]
inp=dict(cfg['actor_input_template']); inp['urls']=[{'url':b['url']} for b in main_brands]
inp['limitPerSource']=A.limit_per_source
if A.period: inp['scrapePageAds.period']=A.period
else: inp.pop('scrapePageAds.period',None)
inp['count']=len(main_brands)*(A.limit_per_source+30)
call={'actor':cfg['actor'],'input':inp,'waitSecs':0,'callOptions':{'maxTotalChargeUsd':cfg['max_charge_usd_per_run']}}
json.dump(call,open(f'{A.snap}/actor-call.json','w'),indent=1)
jr=dict(cfg['jones_road_input'])
jr['scrapePageAds.activeStatus']=jr.get('scrapePageAds.activeStatus') or 'active'
jr['scrapePageAds.sortBy']=jr.get('scrapePageAds.sortBy') or inp.get('scrapePageAds.sortBy') or 'most_recent'
if A.period: jr['scrapePageAds.period']=A.period
else: jr.pop('scrapePageAds.period',None)
jr['scrapePageAds.countryCode']=jr.get('scrapePageAds.countryCode') or 'ALL'
jr['limitPerSource']=A.limit_per_source
jr['count']=max(jr.get('count') or 0, A.limit_per_source+30)
jr['scrapeAdDetails']=False
jr_cap=float((cfg.get('window_top_impressions') or {}).get('jones_road_max_charge_usd') or 0.5)
jr_call={'actor':cfg['actor'],'input':jr,'waitSecs':0,'callOptions':{'maxTotalChargeUsd':jr_cap},
         'filter_page_id':JR_PAGE_ID,'note':'Keyword search; filter results to page_id 107371600800343. Do not use the Jones Road Page URL.'}
json.dump(jr_call,open(f'{A.snap}/actor-call-jones-road.json','w'),indent=1)
main_cost=inp['count']*cfg['price_per_ad_usd']
jr_cost=jr['count']*cfg['price_per_ad_usd']
print(f"{len(brands)} brands in brands.json; {len(main_brands)} in main batch (Jones Road keyword-only). "
      f"Worst-case main ${main_cost:.2f} (cap ${cfg['max_charge_usd_per_run']}); Jones Road ${jr_cost:.2f} (cap ${jr_cap:.2f}).")
