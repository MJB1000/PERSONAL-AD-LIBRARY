#!/usr/bin/env python3
"""S3-compatible object storage helpers (Cloudflare R2 or any S3 API) for the pipeline.

Replaces the former Node.js helper scripts. Uses boto3 and reads credentials ONLY
from environment variables (or a .env file loaded by paths.py). Nothing secret is printed.

Environment:
  R2_ACCOUNT_ID          Cloudflare account id; endpoint becomes https://<id>.r2.cloudflarestorage.com
  S3_ENDPOINT            full endpoint URL (use instead of R2_ACCOUNT_ID for other S3 providers,
                         or for an R2 jurisdiction endpoint such as https://<id>.eu.r2.cloudflarestorage.com)
  R2_ACCESS_KEY_ID       access key   (alias: AWS_ACCESS_KEY_ID)
  R2_SECRET_ACCESS_KEY   secret key   (alias: AWS_SECRET_ACCESS_KEY)
  R2_BUCKET              bucket name
  S3_REGION              default "auto" (R2); use the provider region for other S3 services
  R2_LIMIT               max bucket size in bytes for uploads. Default 6000000000 (6 GB)
  R2_IG_STOP_BYTES       Instagram pipeline stop line. Default 5500000000 (5.5 GB)

CLI:
  python3 r2_store.py viewer-state OUTDIR         download _viewer/removed-ads.json + downvoted.json
  python3 r2_store.py backup-viewer OUTDIR        download every _viewer/* object (read-only)
  python3 r2_store.py get KEY OUTFILE             read-only download of one object
  python3 r2_store.py size                        {"bytes":N,"objects":N,"ig_bytes":N}
  python3 r2_store.py list [PREFIX]               list keys and sizes
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: F401  (loads .env)

VIEWER_PREFIX = "_viewer/"


class StorageNotConfigured(RuntimeError):
    pass


def _env(*names):
    for n in names:
        v = os.environ.get(n)
        if v and v.strip():
            return v.strip()
    return None


def endpoint_url():
    ep = _env("S3_ENDPOINT", "R2_ENDPOINT")
    if ep:
        return ep.rstrip("/")
    acct = _env("R2_ACCOUNT_ID")
    if acct:
        return f"https://{acct}.r2.cloudflarestorage.com"
    raise StorageNotConfigured("Set S3_ENDPOINT or R2_ACCOUNT_ID (see pipeline/.env.example)")


def bucket():
    b = _env("R2_BUCKET", "S3_BUCKET")
    if not b:
        raise StorageNotConfigured("Set R2_BUCKET (see pipeline/.env.example)")
    return b


_client = None


def client():
    global _client
    if _client is None:
        try:
            import boto3
            from botocore.config import Config
        except ImportError:
            raise SystemExit("boto3 is required for storage access: pip install -r pipeline/requirements.txt")
        key = _env("R2_ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID")
        secret = _env("R2_SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY")
        if not key or not secret:
            raise StorageNotConfigured("Set R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (see pipeline/.env.example)")
        _client = boto3.client(
            "s3",
            endpoint_url=endpoint_url(),
            region_name=_env("S3_REGION", "R2_REGION") or "auto",
            aws_access_key_id=key,
            aws_secret_access_key=secret,
            config=Config(retries={"max_attempts": 3, "mode": "standard"},
                          request_checksum_calculation="when_required",
                          response_checksum_validation="when_required"),
        )
    return _client


def _is_missing(e):
    code = getattr(e, "response", {}).get("Error", {}).get("Code", "")
    status = getattr(e, "response", {}).get("ResponseMetadata", {}).get("HTTPStatusCode")
    return code in ("NoSuchKey", "NotFound", "404") or status == 404


def _status(e):
    return getattr(e, "response", {}).get("ResponseMetadata", {}).get("HTTPStatusCode")


def list_objects(prefix=None):
    """-> dict key -> size"""
    out = {}
    kw = {"Bucket": bucket()}
    if prefix:
        kw["Prefix"] = prefix
    for page in client().get_paginator("list_objects_v2").paginate(**kw):
        for o in page.get("Contents", []) or []:
            out[o["Key"]] = o["Size"]
    return out


def get_bytes(key):
    """-> bytes or None if missing"""
    try:
        r = client().get_object(Bucket=bucket(), Key=key)
    except Exception as e:  # botocore ClientError
        if _is_missing(e):
            return None
        raise
    return r["Body"].read()


def get_json_with_etag(key):
    """-> (data or None, etag or None, missing: bool)"""
    try:
        r = client().get_object(Bucket=bucket(), Key=key)
    except Exception as e:
        if _is_missing(e):
            return None, None, True
        raise
    text = r["Body"].read().decode("utf-8")
    etag = (r.get("ETag") or "").replace('"', "") or None
    return (json.loads(text) if text.strip() else None), etag, False


def get_text_with_etag(key):
    """-> {"etag", "missing", "text"} like the old viewer-json helper"""
    try:
        r = client().get_object(Bucket=bucket(), Key=key)
    except Exception as e:
        if _is_missing(e):
            return {"etag": None, "missing": True, "text": None}
        raise
    return {"etag": (r.get("ETag") or "").replace('"', "") or None, "missing": False,
            "text": r["Body"].read().decode("utf-8")}


def download(key, dest):
    """Read-only download. -> True if downloaded, False if missing."""
    data = get_bytes(key)
    if data is None:
        return False
    os.makedirs(os.path.dirname(os.path.abspath(dest)), exist_ok=True)
    with open(dest, "wb") as f:
        f.write(data)
    return True


def put_json_conditional(key, body_bytes, etag):
    """Conditional write. etag None/'missing' -> only if the object does not exist yet.
    -> 0 ok, 4 precondition failed (object changed meanwhile), raises otherwise."""
    kw = {"Bucket": bucket(), "Key": key, "Body": body_bytes, "ContentType": "application/json",
          "CacheControl": "no-store"}
    if etag in (None, "", "missing"):
        kw["IfNoneMatch"] = "*"
    else:
        kw["IfMatch"] = '"' + etag.strip('"') + '"'
    try:
        client().put_object(**kw)
        return 0
    except Exception as e:
        if _status(e) in (412, 409):
            return 4
        raise


def head_size(key):
    try:
        return client().head_object(Bucket=bucket(), Key=key)["ContentLength"]
    except Exception as e:
        if _is_missing(e):
            return None
        raise


MIME = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp", "gif": "image/gif",
        "mp4": "video/mp4", "webm": "video/webm", "mov": "video/quicktime", "m4v": "video/x-m4v"}


def upload_file(key, path, content_type=None):
    ct = content_type or MIME.get(key.rsplit(".", 1)[-1].lower(), "application/octet-stream")
    size = os.path.getsize(path)
    if size >= 5 * 1024 * 1024:
        client().upload_file(path, bucket(), key, ExtraArgs={"ContentType": ct})
    else:
        with open(path, "rb") as f:
            client().put_object(Bucket=bucket(), Key=key, Body=f.read(), ContentType=ct)


def bucket_size():
    objs = list_objects()
    return {"bytes": sum(objs.values()), "objects": len(objs),
            "ig_bytes": sum(s for k, s in objs.items() if k.startswith("ig/"))}


def r2_limit():
    return float(os.environ.get("R2_LIMIT") or 6e9)


def ig_stop_bytes():
    return float(os.environ.get("R2_IG_STOP_BYTES") or 5.5e9)


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    cmd, rest = argv[0], argv[1:]
    if cmd == "viewer-state" and rest:
        out = rest[0]
        os.makedirs(out, exist_ok=True)
        keys = list_objects(VIEWER_PREFIX)
        print("keys under _viewer/:", [f"{k} {s}" for k, s in sorted(keys.items())])
        for k in ("_viewer/removed-ads.json", "_viewer/downvoted.json"):
            data = get_bytes(k)
            if data is None:
                # a fresh install has no state yet: write empty lists so selection can run
                name = k.split("/")[1]
                empty = {"removed": []} if "removed" in name else {"downvoted": []}
                with open(os.path.join(out, name), "w") as f:
                    json.dump(empty, f)
                print(k, "MISSING -> wrote empty", name)
            else:
                with open(os.path.join(out, k.split("/")[1]), "wb") as f:
                    f.write(data)
                print(k, "OK", len(data))
        return 0
    if cmd == "backup-viewer" and rest:
        out = rest[0]
        for k in sorted(list_objects(VIEWER_PREFIX)):
            dest = os.path.join(out, k[len(VIEWER_PREFIX):])
            download(k, dest)
            print(k, os.path.getsize(dest))
        return 0
    if cmd == "get" and len(rest) == 2:
        ok = download(rest[0], rest[1])
        print("OK" if ok else "MISSING", rest[0])
        return 0 if ok else 3
    if cmd == "size":
        print(json.dumps(bucket_size()))
        return 0
    if cmd == "list":
        for k, s in sorted(list_objects(rest[0] if rest else None).items()):
            print(k, s)
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except StorageNotConfigured as e:
        sys.exit(str(e))
