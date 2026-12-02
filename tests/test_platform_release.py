"""The frozen Platform release is complete, pinned and copied without rewriting evidence."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

from src.platform_release import (
    RELEASE_FILES,
    build_platform_release,
    verify_platform_release,
)


def test_release_copies_results_and_pins_every_file(tmp_path):
    source = tmp_path / "results.json"
    payload = b'{"meta": {"source": "full-run"}, "primary": {}, "C": {}, "D": {}}\n'
    source.write_bytes(payload)
    release = tmp_path / "release"

    manifest = build_platform_release(
        SimpleNamespace(version="test-model"),
        {"name": "Test card", "intended_use": "Test only."},
        output_dir=release,
        results_source=source,
    )

    assert set(manifest["files"]) == set(RELEASE_FILES)
    assert manifest["model_version"] == "test-model"
    assert manifest["results_source"] == str(source)
    # Evidence is copied byte-for-byte, not re-serialized.
    assert (release / "results.json").read_bytes() == payload
    for name, record in manifest["files"].items():
        assert record["bytes"] == (release / name).stat().st_size
        assert len(record["sha256"]) == 64
    assert verify_platform_release(release) == []

    (release / "model_card.json").write_text("{}", encoding="utf-8")
    problems = verify_platform_release(release)
    assert any("checksum mismatch" in problem for problem in problems)


def test_release_uses_a_labelled_placeholder_without_a_full_run(tmp_path):
    release = tmp_path / "release"
    manifest = build_platform_release(
        SimpleNamespace(version="quick"),
        {"name": "Quick card"},
        output_dir=release,
        results_source=tmp_path / "missing.json",
    )
    body = json.loads((release / "results.json").read_text(encoding="utf-8"))
    assert body["meta"]["quick"] is True
    assert body["meta"]["source"] == "platform-release-placeholder"
    assert "reproduce" in body["meta"]["note"]
    assert manifest["results_source"].startswith("generated placeholder")
    assert verify_platform_release(release) == []


def test_selfcheck_fails_loudly_when_platform_data_is_empty(tmp_path):
    script = Path(__file__).resolve().parents[1] / "deploy" / "selfcheck.py"
    deploy = tmp_path / "deploy"
    deploy.mkdir()
    shutil.copy(script, deploy / "selfcheck.py")
    (tmp_path / "platform_data").mkdir()

    result = subprocess.run(
        [sys.executable, str(deploy / "selfcheck.py")],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode != 0
    assert "platform_data is empty" in result.stderr
