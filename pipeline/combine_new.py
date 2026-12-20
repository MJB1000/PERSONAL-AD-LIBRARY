#!/usr/bin/env python3
"""combine_new.py SNAP : merge the new-brands selection (SNAP/new/*) into the main selection (SNAP/*) before upload + make_repo.
Run after BOTH `select_window.py $SNAP --top 5` and `select_window.py $SNAP/new --top 3` (new brands live only in $SNAP/new)."""
import json,sys,os
S=sys.argv[1].rstrip('/'); N=S+'/new'
a=json.load(open(f'{S}/ads-viewer-shape.json')); b=json.load(open(f'{N}/ads-viewer-shape.json'))
ids={x['ad_id'] for x in a}; assert not ids&{x['ad_id'] for x in b}, 'overlap main/new'
al=json.load(open(f'{S}/upload-allowlist.json')); bl=json.load(open(f'{N}/upload-allowlist.json'))
assert isinstance(al,list) and isinstance(bl,list)
ms=json.load(open(f'{S}/_media_stats.json')); mn=json.load(open(f'{N}/_media_stats.json'))
assert not set(ms['filter'])&set(mn['filter']), 'brand in both runs'
for k in ('main_only',): pass
os.rename(f'{S}/ads-viewer-shape.json',f'{S}/ads-viewer-shape.main-only.json'); os.rename(f'{S}/upload-allowlist.json',f'{S}/upload-allowlist.main-only.json'); os.rename(f'{S}/_media_stats.json',f'{S}/_media_stats.main-only.json')
json.dump(a+b,open(f'{S}/ads-viewer-shape.json','w'),indent=1)
json.dump(sorted(set(al)|set(bl)),open(f'{S}/upload-allowlist.json','w'),indent=1)
ms['filter'].update(mn['filter']); ms['new_brands_top']=mn.get('top'); 
for k in ('rank_notes',):
    if isinstance(ms.get(k),dict) and isinstance(mn.get(k),dict): ms[k].update(mn[k])
json.dump(ms,open(f'{S}/_media_stats.json','w'),indent=1)
print(len(a),'main +',len(b),'new brands =',len(a)+len(b),'ads')
