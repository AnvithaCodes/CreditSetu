"""The production image installs requirements.txt (via requirements-postgres.txt) only.

Every third-party package that ``src/`` imports at module level must therefore be declared in
requirements.txt; a dev-only declaration lets pytest pass while the container crash-loops at
``import src.api.main`` (regression: httpx was only in requirements-dev.txt). Optional extras
(requirements-translation.txt) may only be imported lazily, inside a function or a ``try``.
"""
import ast
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# import name -> distribution name, where they differ
DIST = {"sklearn": "scikit-learn", "dotenv": "python-dotenv", "bs4": "beautifulsoup4", "argon2": "argon2-cffi",
        "sqlalchemy": "SQLAlchemy", "indic_transliteration": "indic-transliteration"}
# installed as a dependency of a declared package
TRANSITIVE = {"starlette": "fastapi"}


def _declared(path):
    names = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        if line and not line.startswith("-"):
            names.add(re.split(r"[\[=<>~!; ]", line, maxsplit=1)[0].lower())
    return names


def _imports():
    """(module, file, lazy) for every absolute import in src/; lazy = inside a function or try."""
    found = []
    for file in (ROOT / "src").rglob("*.py"):
        tree = ast.parse(file.read_text(encoding="utf-8"))
        lazy_nodes = set()
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Try)):
                lazy_nodes.update(id(n) for n in ast.walk(node) if n is not node or isinstance(node, ast.Try))
        for node in ast.walk(tree):
            names = []
            if isinstance(node, ast.Import):
                names = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
                names = [node.module]
            for name in names:
                top = name.split(".")[0]
                if top != "src" and top not in sys.stdlib_module_names:
                    found.append((top, file.relative_to(ROOT).as_posix(), id(node) in lazy_nodes))
    return found


def test_module_level_imports_are_runtime_requirements():
    runtime = _declared(ROOT / "requirements.txt")
    missing = sorted({
        (mod, file) for mod, file, lazy in _imports()
        if not lazy and DIST.get(mod, mod).lower() not in runtime and TRANSITIVE.get(mod, "").lower() not in runtime
    })
    assert not missing, f"imported at module level but not in requirements.txt: {missing}"


def test_optional_extras_are_imported_lazily():
    optional = _declared(ROOT / "requirements-translation.txt") - _declared(ROOT / "requirements.txt")
    eager = sorted({(mod, file) for mod, file, lazy in _imports()
                    if DIST.get(mod, mod).lower() in optional and not lazy})
    assert not eager, f"optional translation packages imported at module level: {eager}"
