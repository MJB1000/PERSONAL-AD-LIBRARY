#!/usr/bin/env python3
"""Download catalog media from the bucket into the local media tree (read-only on the bucket).

The selectors (select_window.py and the legacy selectors) detect duplicate creatives by
comparing poster/video bytes and poster dHash against the media of ads already in the
catalog. Those comparisons need the catalog media on disk under VIEWER_MEDIA_DIR
(default <repo>/public/media). Media is normally served from the bucket, so run this
before a pull when the local tree is missing or incomplete.

Usage:
  python3 media_sync.py [--ads VIEWER_DATA_DIR/ads.json] [--root VIEWER_MEDIA_DIR] [--workers 8] [--dry-run]

Only files referenced by ads in the catalog are fetched ({brand}/{ad_id}/poster.jpg|video.mp4).
Existing local files with the same size are kept. Nothing is uploaded or deleted.
"""
import argparse
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths
import r2_store


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ads", default=os.path.join(paths.VIEWER_DATA_DIR, "ads.json"))
    ap.add_argument("--root", default=paths.VIEWER_MEDIA_DIR)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    ads = json.load(open(a.ads))
    remote = r2_store.list_objects()
    want = []
    for ad in ads:
        for rel in (ad.get("posters") or []) + (ad.get("videos") or []):
            key = rel[len("media/"):] if rel.startswith("media/") else rel
            if key.startswith("ig/"):
                continue
            want.append(key)
    want = sorted(set(want))
    todo = [k for k in want if k in remote and not (
        os.path.exists(os.path.join(a.root, k)) and os.path.getsize(os.path.join(a.root, k)) == remote[k])]
    missing_remote = [k for k in want if k not in remote]
    print(json.dumps({"catalog_media": len(want), "to_download": len(todo),
                      "download_bytes": sum(remote[k] for k in todo), "not_in_bucket": len(missing_remote),
                      "root": a.root}))
    if a.dry_run:
        return 0
    failed = []

    def one(k):
        try:
            return None if r2_store.download(k, os.path.join(a.root, k)) else k
        except Exception:
            return k

    with ThreadPoolExecutor(a.workers) as ex:
        failed = [k for k in ex.map(one, todo) if k]
    print(json.dumps({"downloaded": len(todo) - len(failed), "failed": failed[:20]}))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
