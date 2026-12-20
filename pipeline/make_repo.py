#!/usr/bin/env python3
"""Build merged-for-repo/{ads.json,brands-seed.json} + README.md for a capture snapshot.
Usage: python3 make_repo.py SNAPDIR --main <sha> --ads-blob <sha> --seed-blob <sha> [--state viewer-state-dir] [--r2-before N --r2-after N] [--apify-note TEXT]
Base = SNAPDIR/backups/viewer-ads.before.json + viewer-brands-seed.before.json (must be byte-identical to main; blob shas are checked).
Existing seed brand entries are left unchanged; adds top-level pilot_add_<date> + collector_notes.<snap>.
"""
import json, os, hashlib, argparse, collections, shutil, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths
ap=argparse.ArgumentParser(); ap.add_argument('snap'); ap.add_argument('--main',required=True)
ap.add_argument('--ads-blob',required=True); ap.add_argument('--seed-blob',required=True); ap.add_argument('--state',default=None)
ap.add_argument('--add-brands',default=None,help='JSON list of new seed brand entries to append to seed["brands"]')
ap.add_argument('--r2-before',type=int,default=None); ap.add_argument('--r2-after',type=int,default=None); ap.add_argument('--apify-note',default='')
ap.add_argument('--viewer-data',default=None,help='also copy merged files into this viewer data dir if it exists (default VIEWER_DATA_DIR)')
ap.add_argument('--no-blob-check',action='store_true',help='skip the main/blob sha checks (use when the base files were copied straight from the checkout)')
A=ap.parse_args(); H=os.path.abspath(A.snap); SNAP=os.path.basename(H)
def blob(b): return hashlib.sha1(b'blob %d\0'%len(b)+b).hexdigest()
def enc(o): return (json.dumps(o,indent=2,ensure_ascii=True)+'\n').encode()
ab=open(f'{H}/backups/viewer-ads.before.json','rb').read(); sb=open(f'{H}/backups/viewer-brands-seed.before.json','rb').read()
assert A.no_blob_check or (blob(ab)==A.ads_blob and blob(sb)==A.seed_blob), 'backups are not main'
base=json.loads(ab); seed=json.loads(sb); assert enc(base)==ab and enc(seed)==sb
NEWB=json.load(open(A.add_brands)) if A.add_brands else []
assert not ({b['slug'] for b in NEWB}&{b['slug'] for b in seed['brands']}), 'brand already in seed'
seed0_n=len(seed['brands'])
seed['brands']=seed['brands']+NEWB
new=json.load(open(f'{H}/ads-viewer-shape.json')); ms=json.load(open(f'{H}/_media_stats.json'))
st=A.state or f'{H}/viewer-state'
blocked={x['ad_id'] for x in json.load(open(f'{st}/removed-ads.json'))['removed']}|{x['ad_id'] for x in json.load(open(f'{st}/downvoted.json'))['downvoted']}
ids=[a['ad_id'] for a in new]
assert len(ids)==len(set(ids)) and not set(ids)&{a['ad_id'] for a in base} and not set(ids)&blocked, 'overlap'
assert {a['brand_slug'] for a in new}<={b['slug'] for b in seed['brands']}
for a in new: assert a['posters'], a['ad_id']
c=collections.Counter(a['brand_slug'] for a in new)
date=SNAP.rsplit('-',3); dkey='_'.join(SNAP.split('-')[-3:])
NK=SNAP.replace('-','_')
top=ms.get('top') or ms.get('cap'); rank=ms.get('rank_summary') or 'ranked by highest impressions (fallback actor most_recent order when a brand lacks comparable impression data)'
note=(f"{SNAP}: {len(new)} new ad_ids ("+', '.join(f'{k} +{v}' for k,v in sorted(c.items()))+f"). Window: start date (Australia/Melbourne) >= {ms['window_start']}; {rank}, exclude dupes, then top {top} new per brand. "
      "Skipped ad_ids in ads.json, removed-ads.json, downvoted.json, non-English, same-creative duplicates and byte-identical posters. "
      "curious_coder/facebook-ads-library-scraper, one batched run of approved brand Page URLs (Jones Road Page URL omitted; keyword run filtered to page_id 107371600800343). "+A.apify_note+
      f" Existing seed entries left unchanged"+(f"; {len(NEWB)} new brand entries appended ({', '.join(b['slug'] for b in NEWB)})" if NEWB else "")+f". Snapshot {SNAP}/")
merged=base+new; s2=dict(seed); s2['pilot_add_'+dkey]=SNAP; s2['collector_notes']=dict(seed['collector_notes']); s2['collector_notes'][NK]=note
os.makedirs(f'{H}/merged-for-repo',exist_ok=True)
ma=enc(merged); msd=enc(s2)
open(f'{H}/merged-for-repo/ads.json','wb').write(ma); open(f'{H}/merged-for-repo/brands-seed.json','wb').write(msd)
for src,dst in (('ads.json','ads.json'),('brands-seed.json','brands-seed.json')):
    vd=A.viewer_data or paths.VIEWER_DATA_DIR
    if A.viewer_data and os.path.isdir(vd): shutil.copyfile(f'{H}/merged-for-repo/{src}',f'{vd}/{dst}')
if os.path.isfile(paths.BRANDS_SEED_MASTER):
    m=json.load(open(paths.BRANDS_SEED_MASTER)); m['pilot_add_'+dkey]=SNAP; m.setdefault('collector_notes',{})[NK]=note
    open(paths.BRANDS_SEED_MASTER,'w').write(json.dumps(m,indent=1,ensure_ascii=False))
names=', '.join(sorted(c)); names_new=', '.join(b['slug'] for b in NEWB)
readme=f"""# {SNAP}: {len(new)} new Meta ads

Base: main @ {A.main[:7]} (public/data/ads.json blob {A.ads_blob[:8]}, {len(base)} ads; brands-seed.json blob {A.seed_blob[:8]}, {seed0_n} brands).
Media for every new ad is ALREADY in R2 (`{{brand_slug}}/{{ad_id}}/poster.jpg|video.mp4`). Do not upload media.

## Steps to publish (viewer repository)
1. Check main's `public/data/ads.json` is still blob {A.ads_blob[:8]} and `public/data/brands-seed.json` is still blob {A.seed_blob[:8]}. If either changed, stop and report.
2. Copy byte for byte:
   - `merged-for-repo/ads.json` -> `public/data/ads.json` ({len(merged)} ads = {len(base)} + {len(new)} appended; blob {blob(ma)[:8]}, {len(ma):,} bytes)
   - `merged-for-repo/brands-seed.json` -> `public/data/brands-seed.json` ({seed0_n} existing brands unchanged{f' + {len(NEWB)} new brand entries appended ('+names_new+')' if NEWB else ''}; adds `pilot_add_{dkey}` and `collector_notes.{NK}`; blob {blob(msd)[:8]}, {len(msd):,} bytes)
   Commit: "Add {len(new)} new ads from the {SNAP} capture." If a test pins the catalog size, update it to {len(merged)}.
3. `npm run typecheck && npm run lint && npm test && npm run build`, then fast-forward main (or open a pull request) and wait for the production deploy to finish.
4. AFTER the deploy is live: `npm run group-variants -- --base "$VIEWER_BASE_URL" --password "$VIEWER_PASSWORD"`
   (it fetches media from the live /api/media route, which 404s for ads not in the deployed catalog). Commit `public/data/variant-groups.json`
   ("Group variants for the {SNAP} capture."), rerun the checks, fast-forward main, and deploy again.
5. Smoke test: new ads appear under {names}.

Do NOT run any full media upload (it would restore purged media), and do not edit removed-ads.json/downvoted.json.
"""
open(f'{H}/README.md','w').write(readme)
json.dump({'snapshot':SNAP,'base':{'main':A.main,'ads':len(base),'ads_blob':A.ads_blob,'seed_blob':A.seed_blob},'new_ads':len(new),'per_brand':dict(c),
  'merged':{'ads':len(merged),'ads_blob':blob(ma),'seed_blob':blob(msd)},'filter':ms['filter'],'window_start':ms['window_start'],
  'r2':{'before_bytes':A.r2_before,'after_bytes':A.r2_after},'apify':A.apify_note},open(f'{H}/summary.json','w'),indent=1)
print(len(merged),blob(ma),len(ma)); print(blob(msd),len(msd)); print(dict(c))
