#!/usr/bin/env python3
"""Upload NEW ad media to the bucket, safely and only for an explicit allowlist.

SAFETY RULE: an upload or plan must always be restricted with BOTH --brand (ONLY_BRAND)
and --allowlist (ONLY_ADS). A full upload of the local media tree is refused, because it
could restore media that was deliberately purged (removed or downvoted ads).

Usage (media source defaults to VIEWER_MEDIA_DIR, i.e. <repo>/public/media):
  python3 upload_media.py plan   --brand SLUG --allowlist SNAP/upload-allowlist.json [--root DIR]
  python3 upload_media.py upload --brand SLUG --allowlist SNAP/upload-allowlist.json [--root DIR]
  python3 upload_media.py verify-new --allowlist SNAP/upload-allowlist.json     (read-only check)

ONLY_BRAND / ONLY_ADS / R2_LIMIT environment variables are accepted as well.
The allowlist is a JSON list of "brand_slug/ad_id" strings (written by select_window.py).
Keys in the bucket are {brand_slug}/{ad_id}/poster.jpg and {brand_slug}/{ad_id}/video.mp4.

plan lists the bucket, compares sizes and prints projected size; it exits 2 if the
projection would exceed R2_LIMIT (default 6 GB) and 3 on unknown file extensions.
upload does the same checks, then uploads missing or size-changed files (4 workers, 3 tries).
verify-new checks that every allowlisted ad has its poster in the bucket.
"""
import argparse
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths
import r2_store

KNOWN = set(r2_store.MIME)


def walk(root, brand, allow):
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        for fn in filenames:
            if fn.startswith(".") or fn == "README.md":
                continue
            p = os.path.join(dirpath, fn)
            key = os.path.relpath(p, root).replace(os.sep, "/")
            if brand and not key.startswith(brand + "/"):
                continue
            if allow is not None and "/".join(key.split("/")[:2]) not in allow:
                continue
            out.append({"p": p, "key": key, "size": os.path.getsize(p)})
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mode", choices=["plan", "upload", "verify-new"])
    ap.add_argument("--brand", default=os.environ.get("ONLY_BRAND"))
    ap.add_argument("--allowlist", default=os.environ.get("ONLY_ADS"))
    ap.add_argument("--root", default=paths.VIEWER_MEDIA_DIR)
    ap.add_argument("--limit", type=float, default=None, help="bytes; default R2_LIMIT or 6e9")
    ap.add_argument("--workers", type=int, default=4)
    a = ap.parse_args()

    if not a.allowlist:
        sys.exit("REFUSED: --allowlist (ONLY_ADS) is required. Never run a full upload.")
    allow = set(json.load(open(a.allowlist)))
    if a.mode in ("plan", "upload") and not a.brand:
        sys.exit("REFUSED: --brand (ONLY_BRAND) is required for plan/upload. Never run a full upload.")
    limit = a.limit if a.limit is not None else r2_store.r2_limit()

    if a.mode == "verify-new":
        remote = r2_store.list_objects()
        missing = sorted(k for k in allow if f"{k}/poster.jpg" not in remote)
        print(json.dumps({"allowlisted": len(allow), "missing_posters": missing,
                          "remote_bytes": sum(remote.values()), "remote_objects": len(remote)}))
        return 1 if missing else 0

    if not os.path.isdir(a.root):
        sys.exit(f"media root not found: {a.root} (set VIEWER_MEDIA_DIR or --root)")
    local = walk(a.root, a.brand, allow)
    remote = r2_store.list_objects()
    remote_bytes = sum(remote.values())
    todo = [f for f in local if remote.get(f["key"]) != f["size"]]
    planned = sum(f["size"] for f in todo)
    unknown = sorted({f["key"].rsplit(".", 1)[-1].lower() for f in local if "." in f["key"]} - KNOWN)
    print(json.dumps({"brand": a.brand, "remote_objects": len(remote), "remote_bytes": remote_bytes,
                      "local_files": len(local), "local_bytes": sum(f["size"] for f in local),
                      "to_upload": len(todo), "skipped": len(local) - len(todo), "planned_bytes": planned,
                      "projected": remote_bytes + planned, "limit": limit, "unknown_ext": unknown}))
    if remote_bytes + planned > limit:
        print("ABORT: projected size exceeds LIMIT", file=sys.stderr)
        return 2
    if unknown:
        print("ABORT: unknown extensions", file=sys.stderr)
        return 3
    if a.mode == "plan":
        return 0

    ok, failed = 0, []

    def one(f):
        for attempt in range(1, 4):
            try:
                r2_store.upload_file(f["key"], f["p"])
                return None
            except Exception as e:
                if attempt == 3:
                    return {"key": f["key"], "err": type(e).__name__}
                time.sleep(attempt)

    with ThreadPoolExecutor(a.workers) as ex:
        for res in ex.map(one, todo):
            if res:
                failed.append(res)
            else:
                ok += 1
    print(json.dumps({"uploaded": ok, "skipped": len(local) - len(todo), "failed": len(failed), "failures": failed}))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
