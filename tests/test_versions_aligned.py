"""CI, the Dockerfile and README must name the same Python and Node versions.

.python-version is the single source for Python; Node is read from the Dockerfile.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PY = (ROOT / ".python-version").read_text().strip()
DOCKERFILE = (ROOT / "Dockerfile").read_text()
CI = (ROOT / ".github" / "workflows" / "ci.yml").read_text()
README = (ROOT / "README.md").read_text(encoding="utf-8")
NODE = re.search(r"FROM node:(\d+)", DOCKERFILE).group(1)


def test_python_version_is_aligned():
    assert re.fullmatch(r"3\.\d+", PY)
    assert f"FROM python:{PY}-slim" in DOCKERFILE
    assert "python-version-file: .python-version" in CI
    assert f"Python {PY}" in README


def test_node_version_is_aligned():
    assert f"node-version: {NODE}" in CI
    assert f"Node {NODE}" in README


def test_readme_has_no_blank_line_inside_an_inline_code_span():
    """A blank line inside `...` ends the paragraph in Markdown and garbles everything after it."""
    for paragraph in README.split("\n\n"):
        assert paragraph.count("`") % 2 == 0 or "```" in paragraph, paragraph[:120]
