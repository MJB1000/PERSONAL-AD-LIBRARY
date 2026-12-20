"""Platform-agnostic paths and environment for the pipeline.

Every location the pipeline uses can be overridden with an environment variable.
Defaults are relative to the repository checkout, so nothing depends on a
particular machine layout.

  AD_ARCHIVE_REPO     repository root (the checkout that contains pipeline/).
                      Default: the parent folder of this file's folder.
  AD_ARCHIVE_ROOT     working root for snapshots, run folders, insights masters and
                      Instagram-saves state. Default: <repo>/work (git-ignored).
  VIEWER_DATA_DIR     folder holding the viewer's ads.json / brands-seed.json /
                      ad-insights.json. Default: <repo>/public/data
  VIEWER_MEDIA_DIR    local media tree {brand}/{ad_id}/poster.jpg|video.mp4 used for
                      duplicate checks and as the upload source. Default: <repo>/public/media
                      (point it at a folder filled by media_sync.py if media lives only in the bucket)
  SNAPSHOTS_DIR       where capture snapshots live. Default: <AD_ARCHIVE_ROOT>/snapshots
  INSIGHTS_DIR        transcripts/tags/tag-overrides masters. Default: <AD_ARCHIVE_ROOT>/insights
  IG_STATE_DIR        Instagram-saves state. Default: <AD_ARCHIVE_ROOT>/ig-saves
  BRANDS_SEED_MASTER  optional local master copy of brands-seed.json that make_repo.py
                      updates when it exists. Default: <AD_ARCHIVE_ROOT>/brands-seed.json
  AD_ARCHIVE_TZ       IANA timezone used for start-date windows. Default: Australia/Melbourne
  VIEWER_BASE_URL     public URL of the deployed viewer (used in AD DROP payloads and
                      variant grouping). Default: http://localhost:3000

A .env file in the repository root or in pipeline/ is loaded automatically
(existing environment variables win). Secrets are never printed.
"""
import os
from pathlib import Path

PIPELINE_DIR = Path(__file__).resolve().parent


def _load_dotenv(path):
    try:
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        if k:
            os.environ.setdefault(k, v)


REPO_ROOT = Path(os.environ.get("AD_ARCHIVE_REPO") or PIPELINE_DIR.parent).resolve()
_load_dotenv(REPO_ROOT / ".env")
_load_dotenv(PIPELINE_DIR / ".env")
REPO_ROOT = Path(os.environ.get("AD_ARCHIVE_REPO") or PIPELINE_DIR.parent).resolve()


def _p(env, default):
    return str(Path(os.environ.get(env) or default).expanduser().resolve())


ROOT = _p("AD_ARCHIVE_ROOT", REPO_ROOT / "work")
VIEWER_DATA_DIR = _p("VIEWER_DATA_DIR", REPO_ROOT / "public" / "data")
VIEWER_MEDIA_DIR = _p("VIEWER_MEDIA_DIR", REPO_ROOT / "public" / "media")
SNAPSHOTS_DIR = _p("SNAPSHOTS_DIR", Path(ROOT) / "snapshots")
INSIGHTS_DIR = _p("INSIGHTS_DIR", Path(ROOT) / "insights")
IG_STATE_DIR = _p("IG_STATE_DIR", Path(ROOT) / "ig-saves")
BRANDS_SEED_MASTER = _p("BRANDS_SEED_MASTER", Path(ROOT) / "brands-seed.json")
TZ_NAME = os.environ.get("AD_ARCHIVE_TZ") or "Australia/Melbourne"
VIEWER_BASE_URL = (os.environ.get("VIEWER_BASE_URL") or "http://localhost:3000").rstrip("/")


def venv_python():
    """Path of pipeline/.venv/bin/python (or Scripts/python.exe on Windows), or None."""
    for rel in (".venv/bin/python", ".venv/Scripts/python.exe"):
        p = PIPELINE_DIR / rel
        if p.exists():
            return str(p)
    return None
