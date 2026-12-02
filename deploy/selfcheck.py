"""Startup self-check for the packaged Platform release.

Standard library only (the slim image has no curl). The image trains the served bundle,
copies ``outputs/results.json`` and builds ``outputs/platform_research`` at build time; this
check fails loudly before the API starts if any of it is missing, empty or altered.

    python deploy/selfcheck.py

Exit status 0 means the release and the bundled official-document corpus are usable.
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / "outputs" / "platform_research"
DATA = ROOT / "platform_data"
RELEASE_FILES = ("model.joblib", "model_card.json", "results.json")
CORPUS_FILES = ("legal.json", "news.json", "economic.json", "map.json")


def fail(message: str) -> None:
    print(f"selfcheck: FAIL: {message}", file=sys.stderr)
    raise SystemExit(1)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def check_data() -> list[str]:
    if not DATA.is_dir():
        fail(f"platform_data is missing from the image ({DATA})")
    files = [path for path in DATA.iterdir() if path.is_file()]
    if not files:
        fail(f"platform_data is empty ({DATA}); the legal, news and economic pages would be blank")
    missing = [name for name in CORPUS_FILES if not (DATA / name).is_file()]
    if missing:
        fail(f"platform_data is missing required snapshots: {', '.join(missing)}")
    for name in CORPUS_FILES:
        path = DATA / name
        if path.stat().st_size == 0:
            fail(f"platform_data/{name} is empty")
    try:
        legal = json.loads((DATA / "legal.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        fail(f"platform_data/legal.json is not readable JSON: {exc}")
    if not isinstance(legal, list) or not legal:
        fail("platform_data/legal.json contains no indexed documents")
    return [path.name for path in sorted(files)]


def check_release() -> dict:
    if not RELEASE.is_dir():
        fail(f"the Platform release is missing ({RELEASE}); run `python -m src.cli train` at build time")
    manifest_path = RELEASE / "manifest.json"
    if not manifest_path.is_file():
        fail(f"the Platform release has no manifest ({manifest_path})")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        fail(f"the Platform release manifest is not readable JSON: {exc}")
    files = manifest.get("files")
    if not isinstance(files, dict):
        fail("the Platform release manifest has no file checksums")
    for name in RELEASE_FILES:
        path = RELEASE / name
        if not path.is_file() or path.stat().st_size == 0:
            fail(f"the Platform release file is missing or empty: {path}")
        expected = (files.get(name) or {}).get("sha256")
        if not expected:
            fail(f"the Platform release manifest has no checksum for {name}")
        if sha256(path) != expected:
            fail(f"the Platform release checksum does not match for {name}; rebuild the image")
    return manifest


def main() -> int:
    data_files = check_data()
    manifest = check_release()
    print(
        "selfcheck: OK "
        f"({len(data_files)} platform_data files, "
        f"{len(RELEASE_FILES)} frozen release files, model {manifest.get('model_version')})"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
