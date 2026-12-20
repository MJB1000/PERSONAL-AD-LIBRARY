#!/usr/bin/env python3
"""AD DROP handoff helper.

Reads the viewer's AD DROP queue (R2 _viewer/adrop-queue.json, written by the viewer's
"Send to AD DROP" button) and prints one JSON payload per queued ad for the AD DROP workflow.

Usage:
  python3 adrop_handoff.py                 # payloads for status=="queued" (JSON array on stdout)
  python3 adrop_handoff.py --all           # include already-sent items
  python3 adrop_handoff.py --out FILE      # also write the payload array to FILE
  python3 adrop_handoff.py --mark-sent ID[,ID...]   # set status "sent" + sent_at (conditional R2 write)
  python3 adrop_handoff.py --queue-file F  # read a local copy instead of R2 (testing)

Data sources (read-only): the current catalog (--catalog, else VIEWER_DATA_DIR/ads.json, else the newest
SNAPSHOTS_DIR/*/merged-for-repo/ads.json), ad-insights (transcripts + tags) from --insights, else
VIEWER_DATA_DIR/ad-insights.json, else INSIGHTS_DIR/{transcripts,tags}.json.
Bucket access goes through r2_store.py (credentials from env; secrets are never printed).
"""
import argparse, glob, json, os, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths
import r2_store
from datetime import datetime, timezone

VIEWER = paths.VIEWER_BASE_URL
QUEUE_KEY = "_viewer/adrop-queue.json"

def r2_get():
    try:
        return r2_store.get_text_with_etag(QUEUE_KEY)
    except Exception as e:
        sys.exit("R2 read failed: " + type(e).__name__)

def r2_put(doc, etag):
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(doc, f, indent=2); path = f.name
    try:
        code = r2_store.put_json_conditional(QUEUE_KEY, open(path, "rb").read(), etag)
        return code, ""
    except Exception as e:
        return 1, type(e).__name__
    finally:
        os.remove(path)

def parse_queue(text):
    if not text: return {"version": 1, "items": []}
    d = json.loads(text)
    if isinstance(d, list): d = {"version": 1, "items": d}
    d.setdefault("items", [])
    return d

def latest_catalog():
    vd = os.path.join(paths.VIEWER_DATA_DIR, "ads.json")
    if os.path.exists(vd): return vd
    cands = sorted(glob.glob(os.path.join(paths.SNAPSHOTS_DIR, "*/merged-for-repo/ads.json"))
                   + glob.glob(os.path.join(paths.ROOT, "*/merged-for-repo/ads.json")), key=os.path.getmtime, reverse=True)
    return cands[0] if cands else None

def load_insights(path):
    ins = {}
    if path and os.path.exists(path):
        d = json.load(open(path)); return d.get("ads", d)
    vi = os.path.join(paths.VIEWER_DATA_DIR, "ad-insights.json")
    if os.path.exists(vi):
        d = json.load(open(vi)); return d.get("ads", d)
    tr = json.load(open(os.path.join(paths.INSIGHTS_DIR, "transcripts.json"))) if os.path.exists(os.path.join(paths.INSIGHTS_DIR, "transcripts.json")) else {}
    tg = json.load(open(os.path.join(paths.INSIGHTS_DIR, "tags.json"))) if os.path.exists(os.path.join(paths.INSIGHTS_DIR, "tags.json")) else {}
    for k in set(tr) | set(tg):
        ins[k] = {"transcript": (tr.get(k) or {}).get("text") or "", "tags": tg.get(k)}
    return ins

def payload(item, ad, ins):
    i = item["ad_id"]
    media = []
    if ad:
        media = [f"{VIEWER}/{p.lstrip('/')}" for p in (ad.get("videos") or []) + (ad.get("posters") or [])]
    x = ins.get(i) or {}
    return {
        "ad_id": i,
        "brand": (ad or {}).get("page_name") or item.get("brand_name") or item.get("brand"),
        "brand_slug": (ad or {}).get("brand_slug") or item.get("brand"),
        "headline": (ad or {}).get("headline"),
        "ad_copy": (ad or {}).get("body"),
        "description": (ad or {}).get("description"),
        "cta": (ad or {}).get("cta"),
        "landing_page": (ad or {}).get("link_url"),
        "format": "video" if (ad or {}).get("videos") else "image",
        "start_date": (ad or {}).get("start_date"),
        "transcript": x.get("transcript") or "",
        "tags": x.get("tags"),
        "note": item.get("note") or "",
        "queued_at": item.get("queued_at"),
        "status": item.get("status"),
        "meta_ad_library_url": f"https://www.facebook.com/ads/library/?id={i}",
        "viewer_ad_url": f"{VIEWER}/?tab=file&ad={i}" + (f"&brand={ad['brand_slug']}" if ad else ""),
        "viewer_media_urls": media,
        "media_note": "Viewer media URLs need the viewer login cookie (password-protected).",
        "in_catalog": bool(ad),
    }

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true"); ap.add_argument("--out")
    ap.add_argument("--mark-sent"); ap.add_argument("--queue-file")
    ap.add_argument("--catalog"); ap.add_argument("--insights")
    a = ap.parse_args()
    if a.queue_file:
        q = {"text": open(a.queue_file).read(), "etag": None, "missing": False}
    else:
        q = r2_get()
    doc = parse_queue(q["text"])
    if a.mark_sent:
        if a.queue_file: sys.exit("--mark-sent writes R2; do not combine with --queue-file")
        ids = {x.strip() for x in a.mark_sent.split(",") if x.strip()}
        now = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        hit = 0
        for it in doc["items"]:
            if it.get("ad_id") in ids and it.get("status") != "sent":
                it["status"] = "sent"; it["sent_at"] = now; hit += 1
        missing = ids - {it.get("ad_id") for it in doc["items"]}
        if hit:
            code, err = r2_put(doc, q["etag"])
            if code == 4: sys.exit("Queue changed in the viewer meanwhile (etag mismatch); re-run.")
            if code != 0: sys.exit("R2 write failed: " + err[:200])
        print(json.dumps({"marked_sent": hit, "not_found": sorted(missing), "sent_at": now}))
        return
    cat_path = a.catalog or latest_catalog()
    ads = {x["ad_id"]: x for x in json.load(open(cat_path))} if cat_path else {}
    ins = load_insights(a.insights)
    items = [it for it in doc["items"] if a.all or it.get("status") == "queued"]
    out = [payload(it, ads.get(it.get("ad_id")), ins) for it in items]
    s = json.dumps(out, indent=2, ensure_ascii=False)
    if a.out: open(a.out, "w").write(s + "\n")
    print(s)
    print(f"# {len(out)} item(s); catalog={cat_path}", file=sys.stderr)

if __name__ == "__main__":
    main()
