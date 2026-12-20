#!/usr/bin/env python3
"""Run an Apify actor for a prepared call file and save its dataset items (optional helper).

The capture scripts only PREPARE actor inputs (actor-call.json, actor-call-jones-road.json,
actor-call-new.json, runs/<stamp>/apify-input.json). If you trigger Apify another way
(console, API, an MCP integration), save the dataset pages yourself and skip this script.

Usage:
  python3 apify_run.py CALL.json --out SNAP/raw [--name page-001] [--max-charge-usd 2.50]
  python3 apify_run.py IG_RUN_DIR/apify-input.json --actor apify/instagram-scraper --out IG_RUN_DIR --name apify-items

CALL.json may be a prepared call ({"actor","input","callOptions":{"maxTotalChargeUsd":..}})
or a bare actor input (then pass --actor). The charge cap is the minimum of the call file's
maxTotalChargeUsd, --max-charge-usd and APIFY_MAX_CHARGE_USD (default 3.00).
Needs APIFY_TOKEN in the environment. The token is sent as a header and never printed.
Items are saved as {"items":[...],"offset":N} pages of 500 (the format select_window.py reads).
Prints a JSON summary with run id, status, item count and charged USD when reported.
"""
import argparse
import json
import os
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: F401

API = "https://api.apify.com/v2"


def call(method, url, token, body=None, timeout=120):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"null")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("call_file")
    ap.add_argument("--actor")
    ap.add_argument("--out", required=True)
    ap.add_argument("--name", default="page")
    ap.add_argument("--max-charge-usd", type=float)
    ap.add_argument("--memory", type=int, default=None)
    ap.add_argument("--timeout-s", type=int, default=3600)
    a = ap.parse_args()

    token = (os.environ.get("APIFY_TOKEN") or "").strip()
    if not token:
        sys.exit("APIFY_TOKEN is not set (see pipeline/.env.example)")
    d = json.load(open(a.call_file))
    if isinstance(d, dict) and "input" in d and "actor" in d:
        actor, inp = d["actor"], d["input"]
        file_cap = (d.get("callOptions") or {}).get("maxTotalChargeUsd")
    else:
        actor, inp, file_cap = a.actor, d, None
    if not actor:
        sys.exit("No actor: pass --actor or use a prepared call file")
    caps = [float(x) for x in (file_cap, a.max_charge_usd, os.environ.get("APIFY_MAX_CHARGE_USD") or 3.0) if x is not None]
    cap = min(caps)
    if inp.get("scrapeAdDetails"):
        sys.exit("REFUSED: scrapeAdDetails is enabled (extra cost per ad)")

    q = {"maxTotalChargeUsd": cap}
    if a.memory:
        q["memory"] = a.memory
    actor_id = urllib.parse.quote(actor.replace("/", "~"), safe="~")
    run = call("POST", f"{API}/acts/{actor_id}/runs?{urllib.parse.urlencode(q)}", token, inp)["data"]
    run_id = run["id"]
    t0 = time.time()
    while run["status"] in ("READY", "RUNNING"):
        if time.time() - t0 > a.timeout_s:
            sys.exit(f"timed out waiting for run {run_id}")
        time.sleep(10)
        run = call("GET", f"{API}/actor-runs/{run_id}", token)["data"]
    ds = run["defaultDatasetId"]
    os.makedirs(a.out, exist_ok=True)
    offset, total, page = 0, None, 0
    while True:
        items = call("GET", f"{API}/datasets/{ds}/items?format=json&clean=1&limit=500&offset={offset}", token, timeout=300)
        if not items:
            break
        page += 1
        with open(os.path.join(a.out, f"{a.name}-{page:03d}.json" if a.name == "page" else f"{a.name}.json"), "w") as f:
            json.dump({"items": items, "offset": offset}, f, ensure_ascii=False)
        offset += len(items)
        if len(items) < 500:
            break
    total = offset
    print(json.dumps({"run_id": run_id, "status": run["status"], "dataset_id": ds, "items": total,
                      "charged_usd": run.get("usageTotalUsd"), "max_total_charge_usd": cap, "out": a.out}))
    return 0 if run["status"] == "SUCCEEDED" else 1


if __name__ == "__main__":
    sys.exit(main())
