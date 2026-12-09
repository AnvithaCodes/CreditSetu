"""Write TESTS.md (and the README's test line) from REAL test runs: the only place counts live.

    python scripts/gen_tests_md.py                        # run every suite the way CI does
    python scripts/gen_tests_md.py --only pytest,vitest   # re-run some, keep the others' counts
    python scripts/gen_tests_md.py --from-reports reports --strict   # CI: from the jobs' reports

Every number is parsed from the runners' machine-readable output (JUnit XML for pytest, JSON
reporters for Vitest and Playwright); nothing is typed by hand. The output is deterministic --
test counts only, no timestamps, no machine names, no flaky tallies -- so CI can regenerate it
and fail when the committed copy differs (`git diff --exit-code`). A count is the number of
tests the runner reported (skipped ones included), which is the same on every machine; whether
they all PASS is CI's job, shown by the README badge: with --strict (CI) any failed or skipped
test fails the run, so "N tests" in the docs always means N tests that ran and passed.

README, docs and the slides never quote counts; the README's line between the `tests:start` /
`tests:end` markers is rewritten here from the same data. tests/test_tests_md.py keeps it so.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
OUT = ROOT / "TESTS.md"
README = ROOT / "README.md"
REPO = "AnvithaCodes/CreditSetu"
DATA_RE = re.compile(r"<!-- tests-data: (\{.*?\}) -->", re.S)
README_RE = re.compile(r"<!-- tests:start -->.*?<!-- tests:end -->", re.S)
NPX = "npx.cmd" if os.name == "nt" else "npx"
# Playwright through node itself, not npx: on Windows npx.cmd hands its arguments to cmd.exe,
# which reads the "|" in --grep-invert "@visual|@flaky" as a pipe and never starts the suite.
PLAYWRIGHT = ["node", "node_modules/@playwright/test/cli.js", "test"]

# Suite key -> (name, how CI runs it, report file name in --from-reports).
SUITES: dict[str, tuple[str, str, str]] = {
    "pytest": ("Backend: pytest", "`python -m pytest`", "pytest.xml"),
    "vitest": ("Frontend unit: Vitest", "`cd frontend && npm test`", "vitest.json"),
    "e2e": (
        "End-to-end: Playwright + axe (stubbed API and the real API)",
        # "\|": a bare pipe would split the Markdown table cell (GFM renders it as "|").
        r'`cd frontend && E2E_INTEGRATION=1 npx playwright test --grep-invert "@visual\|@flaky"`',
        "e2e.json",
    ),
    "visual": ("Visual regression: Playwright screenshots", "`cd frontend && npm run test:visual`", "visual.json"),
    "quarantine": (
        "Quarantined end-to-end (`@flaky`, run but not blocking; see "
        "[QUARANTINE.md](frontend/tests/e2e/QUARANTINE.md))",
        "`cd frontend && npx playwright test --grep @flaky`",
        "e2e-flaky.json",
    ),
}
# Suites whose failures are reported but do not fail the run (CI runs them non-blocking too).
NON_BLOCKING = {"quarantine"}


# ------------------------------------------------------------------------------ parsing
def parse_pytest(path: Path) -> dict:
    root = ET.parse(path).getroot()
    suites = [root] if root.tag == "testsuite" else root.findall("testsuite")
    total = sum(int(s.get("tests", 0)) for s in suites)
    failed = sum(int(s.get("failures", 0)) + int(s.get("errors", 0)) for s in suites)
    skipped = sum(int(s.get("skipped", 0)) for s in suites)
    names = [
        f"{case.get('classname')}::{case.get('name')}"
        for s in suites
        for case in s.iter("testcase")
        if case.find("skipped") is not None
    ]
    return {"total": total, "failed": failed, "skipped": skipped, "skipped_names": names}


def parse_vitest(path: Path) -> dict:
    d = json.loads(path.read_text(encoding="utf-8"))
    names = [
        a.get("fullName", a.get("title", "?"))
        for f in d.get("testResults", [])
        for a in f.get("assertionResults", [])
        if a.get("status") in ("pending", "skipped", "todo")
    ]
    return {
        "total": d["numTotalTests"],
        "failed": d["numFailedTests"],
        "skipped": d["numPendingTests"] + d.get("numTodoTests", 0),
        "skipped_names": names,
    }


def parse_playwright(path: Path) -> dict:
    d = json.loads(path.read_text(encoding="utf-8"))
    s = d["stats"]
    names: list[str] = []

    def walk(suite: dict, trail: list[str]) -> None:
        for spec in suite.get("specs", []):
            for t in spec.get("tests", []):
                if t.get("status") == "skipped":
                    names.append(" > ".join([*trail, spec["title"]]))
        for child in suite.get("suites", []):
            walk(child, [*trail, child["title"]])

    for top in d.get("suites", []):
        walk(top, [top["title"]])
    # Flaky = failed once, passed on the configured retry: it passed, so it is not a failure.
    return {
        "total": s["expected"] + s["unexpected"] + s["flaky"] + s["skipped"],
        "failed": s["unexpected"],
        "skipped": s["skipped"],
        "skipped_names": names,
    }


PARSERS = {
    "pytest": parse_pytest,
    "vitest": parse_vitest,
    "e2e": parse_playwright,
    "visual": parse_playwright,
    "quarantine": parse_playwright,
}


# ------------------------------------------------------------------------------ running
def run(cmd: list[str], cwd: Path, env: dict | None = None) -> int:
    print("$", " ".join(cmd), flush=True)
    return subprocess.run(cmd, cwd=cwd, env={**os.environ, **(env or {})}).returncode


def run_suite(key: str, out: Path, workers: str) -> int:
    """Run one suite exactly as CI does, writing its report to `out`."""
    if key == "pytest":
        return run([sys.executable, "-m", "pytest", f"--junitxml={out}"], ROOT)
    if key == "vitest":
        return run([NPX, "vitest", "run", "--reporter=default", "--reporter=json", f"--outputFile.json={out}"], FRONTEND)
    env = {"PLAYWRIGHT_JSON_OUTPUT_NAME": str(out)}
    if key == "e2e":
        env["E2E_INTEGRATION"] = "1"
        return run([*PLAYWRIGHT, "--grep-invert", "@visual|@flaky", f"--workers={workers}"], FRONTEND, env)
    if key == "quarantine":
        return run([*PLAYWRIGHT, "--grep", "@flaky", "--pass-with-no-tests", f"--workers={workers}"], FRONTEND, env)
    return run([*PLAYWRIGHT, "--grep", "@visual", f"--workers={workers}"], FRONTEND, env)


# ------------------------------------------------------------------------------ rendering
def fmt(n: int) -> str:
    return f"{n:,}"


def render_tests_md(counts: dict[str, int]) -> str:
    total = sum(counts.values())
    lines = [
        "# Test counts",
        "",
        "_Generated by `python scripts/gen_tests_md.py` from the runners' own reports. Do not edit by "
        "hand: CI regenerates this file on every push and pull request and fails if the committed copy "
        "differs. Other docs link here instead of quoting counts._",
        "",
        "| Suite | How CI runs it | Tests |",
        "|---|---|---:|",
    ]
    for key, (name, cmd, _) in SUITES.items():
        lines.append(f"| {name} | {cmd} | {fmt(counts[key])} |")
    lines += [
        f"| **All suites** | | **{fmt(total)}** |",
        "",
        "Every test runs in CI on every push and pull request. Every test outside quarantine must pass: "
        "the check fails on any failed **or skipped** test (CI installs the optional tools, such as "
        "espeak-ng, that some tests need), and a Playwright test that passes only on its retry counts as "
        "passed. Quarantined tests are known to be flaky. They run and are reported, but do not fail the "
        "build. A test is counted once whatever its outcome, so these numbers are the same on every "
        "machine. Locally, tests that need a missing tool are skipped.",
        "",
        f"<!-- tests-data: {json.dumps(counts, sort_keys=True)} -->",
        "",
    ]
    return "\n".join(lines)


def render_readme_block(counts: dict[str, int]) -> str:
    total = sum(counts.values())
    badge = f"https://github.com/{REPO}/actions/workflows/ci.yml"
    count_badge = f"https://img.shields.io/badge/tests-{total}-informational"
    quarantined = counts.get("quarantine", 0)
    if quarantined:
        suites = (
            f"{fmt(counts['e2e'])} end-to-end and {fmt(counts['visual'])} visual (Playwright), plus "
            f"{fmt(quarantined)} quarantined as flaky (run, but not blocking: "
            "[QUARANTINE.md](frontend/tests/e2e/QUARANTINE.md)). Every other test must pass. "
        )
    else:
        suites = f"{fmt(counts['e2e'])} end-to-end and {fmt(counts['visual'])} visual (Playwright). All must pass. "
    return (
        "<!-- tests:start -->\n"
        f"[![CI]({badge}/badge.svg?branch=main)]({badge}?query=branch%3Amain) "
        f"[![Tests: {fmt(total)}]({count_badge})](TESTS.md)\n\n"
        f"**{fmt(total)} automated tests**, all run in CI on every push: "
        f"{fmt(counts['pytest'])} backend (pytest), {fmt(counts['vitest'])} frontend unit (Vitest), "
        + suites
        + "Generated from the test reports into [TESTS.md](TESTS.md); CI fails if this line is stale.\n"
        "<!-- tests:end -->"
    )


def read_counts() -> dict[str, int]:
    if OUT.exists() and (m := DATA_RE.search(OUT.read_text(encoding="utf-8"))):
        data = json.loads(m.group(1))
        # Older files kept a dict per suite; keep only what is still a plain count.
        return {k: v for k, v in data.items() if isinstance(v, int)}
    return {}


def write(counts: dict[str, int]) -> None:
    missing = [k for k in SUITES if k not in counts]
    if missing:
        raise SystemExit(f"no counts for {', '.join(missing)}: run them (--only {','.join(missing)})")
    OUT.write_text(render_tests_md(counts), encoding="utf-8", newline="\n")
    readme = README.read_text(encoding="utf-8")
    if not README_RE.search(readme):
        raise SystemExit("README.md has no <!-- tests:start --> ... <!-- tests:end --> block")
    README.write_text(README_RE.sub(lambda _: render_readme_block(counts), readme), encoding="utf-8", newline="\n")
    print(f"wrote {OUT.relative_to(ROOT)} and the README test line: {counts}")


# ------------------------------------------------------------------------------ main
def warn(message: str) -> None:
    print(f"::warning::{message}" if os.getenv("GITHUB_ACTIONS") else f"warning: {message}", file=sys.stderr)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", default=",".join(SUITES), help="suites to run (comma separated)")
    ap.add_argument("--from-reports", type=Path, help="read the reports from this folder instead of running")
    ap.add_argument("--strict", action="store_true", help="fail on any skipped test too (CI)")
    ap.add_argument("--e2e-workers", default="2")
    args = ap.parse_args()

    keys = list(SUITES) if args.from_reports else [k.strip() for k in args.only.split(",") if k.strip()]
    unknown = [k for k in keys if k not in SUITES]
    if unknown:
        raise SystemExit(f"unknown suite(s): {', '.join(unknown)}; choose from {', '.join(SUITES)}")

    counts = read_counts()
    problems: list[str] = []
    with tempfile.TemporaryDirectory() as tmp:
        for key in keys:
            report = (args.from_reports / SUITES[key][2]) if args.from_reports else Path(tmp) / SUITES[key][2]
            code = 0 if args.from_reports else run_suite(key, report, args.e2e_workers)
            if not report.exists():
                problems.append(f"{key}: no report at {report} (the suite did not run to completion)")
                continue
            result = PARSERS[key](report)
            counts[key] = result["total"]
            print(f"{key}: {result['total']} tests, {result['failed']} failed, {result['skipped']} skipped", flush=True)
            if key in NON_BLOCKING:
                if result["failed"]:
                    warn(f"{key}: {result['failed']} failed (quarantined, not blocking)")
            elif result["failed"] or code:
                problems.append(f"{key}: {result['failed']} failed (exit {code})")
            if args.strict and result["skipped"]:
                listed = "\n    ".join(result["skipped_names"][:20])
                problems.append(f"{key}: {result['skipped']} skipped; every test must run in CI:\n    {listed}")

    if any(k not in counts for k in SUITES):
        problems.append("missing counts: " + ", ".join(k for k in SUITES if k not in counts))
    else:
        write(counts)
    for p in problems:
        print(f"::error::{p}" if os.getenv("GITHUB_ACTIONS") else f"error: {p}", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
