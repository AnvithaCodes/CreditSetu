"""Freeze the served artefacts the application workspace reads.

The Platform pages never load the mutable development bundle directly. They read a
self-contained release directory::

    outputs/platform_research/model.joblib
    outputs/platform_research/model_card.json
    outputs/platform_research/results.json
    outputs/platform_research/manifest.json

``python -m src.cli train`` builds it from the bundle it just trained, so an image has
the same pinned model, model card and full-run evidence that the research pages report.
The manifest stores a SHA-256 for every release file; ``deploy/selfcheck.py`` verifies it
before the container starts serving traffic.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import joblib

from src import config

RELEASE_DIRNAME = "platform_research"
RELEASE_FILES = ("model.joblib", "model_card.json", "results.json")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _placeholder_results() -> dict:
    """A valid, clearly labelled release when no full experiment run is present.

    ``train`` is usable on a clean checkout; the research pages then say the evidence
    file is a placeholder rather than pretending a full run exists.
    """
    return {
        "meta": {
            "quick": True,
            "n": 0,
            "source": "platform-release-placeholder",
            "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "note": "Run `python -m src.cli reproduce` to replace this with the full experiment run.",
        },
        "primary": {},
        "C": {},
        "D": {},
    }


def build_platform_release(
    bundle,
    model_card: dict,
    *,
    output_dir: Path | None = None,
    results_source: Path | None = None,
) -> dict:
    """Write the frozen Platform release and its SHA-256 manifest.

    ``bundle`` is the exact :class:`src.model.ModelBundle` served by the API. The result
    file is copied byte-for-byte when available so the release keeps the committed full
    run's provenance. Returns the manifest for callers that want to print/check it.
    """
    release = Path(output_dir) if output_dir is not None else config.OUTPUTS_DIR / RELEASE_DIRNAME
    release.mkdir(parents=True, exist_ok=True)

    joblib.dump(bundle, release / "model.joblib")

    card = {
        **model_card,
        "release": {
            "schema": 1,
            "frozen_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": "python -m src.cli train",
        },
    }
    (release / "model_card.json").write_text(
        json.dumps(card, indent=2, default=str), encoding="utf-8"
    )

    source = Path(results_source) if results_source is not None else config.RESULTS_PATH
    if source.is_file():
        raw = source.read_bytes()
        try:
            parsed = json.loads(raw)
        except ValueError as exc:
            raise RuntimeError(f"The results file is not valid JSON: {source}") from exc
        if not isinstance(parsed, dict):
            raise RuntimeError(f"The results file must contain a JSON object: {source}")
        (release / "results.json").write_bytes(raw)
        results_origin = str(source)
    else:
        (release / "results.json").write_text(
            json.dumps(_placeholder_results(), indent=2), encoding="utf-8"
        )
        results_origin = "generated placeholder (no full run found)"

    files = {}
    for name in RELEASE_FILES:
        path = release / name
        files[name] = {"sha256": sha256_file(path), "bytes": path.stat().st_size}
    manifest = {
        "schema": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "model_version": getattr(bundle, "version", None),
        "results_source": results_origin,
        "files": files,
    }
    (release / "manifest.json").write_text(
        json.dumps(manifest, indent=2), encoding="utf-8"
    )
    return manifest


def verify_platform_release(release: Path | None = None) -> list[str]:
    """Return human-readable problems with a release directory (empty means valid)."""
    release = Path(release) if release is not None else config.OUTPUTS_DIR / RELEASE_DIRNAME
    problems: list[str] = []
    manifest_path = release / "manifest.json"
    if not manifest_path.is_file():
        return [f"missing release manifest: {manifest_path}"]
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return [f"cannot read release manifest: {exc}"]
    files = manifest.get("files")
    if not isinstance(files, dict):
        return ["release manifest has no file checksums"]
    for name in RELEASE_FILES:
        expected = (files.get(name) or {}).get("sha256")
        path = release / name
        if not path.is_file() or path.stat().st_size == 0:
            problems.append(f"missing or empty release file: {path}")
            continue
        if not expected or sha256_file(path) != expected:
            problems.append(f"release checksum mismatch: {path}")
    return problems
