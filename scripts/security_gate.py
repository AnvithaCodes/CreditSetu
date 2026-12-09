"""Dependency audit gate: fail on high or critical findings that are not on the reviewed allow-list.

    pip-audit -r requirements-postgres.txt -r requirements-translation.txt --format json --output reports/pip-audit.json
    (cd frontend && npm audit --omit=dev --json > ../reports/npm-audit.json)
    python scripts/security_gate.py --pip reports/pip-audit.json --npm reports/npm-audit.json

* npm audit reports a severity for each advisory. pip-audit does not, so each Python advisory is
  looked up on OSV (api.osv.dev): the GitHub advisory (GHSA) record carries the severity, and a
  PYSEC or CVE id is followed to its GHSA alias.
* High, critical and unknown severities fail the gate. Unknown fails closed, so an OSV outage
  or an advisory nobody has rated yet is never waved through. Low and moderate are listed, not failed.
* A finding passes only if a reviewed entry in .github/security/audit-allowlist.toml names its
  ecosystem, package and advisory id (or an alias). An entry lasts at most 90 days. An expired
  or malformed entry fails the gate. An entry that matches nothing is flagged for removal.
* A missing or unreadable report fails the gate: a scanner that did not run is not a clean scan.

Exit code 0 = pass, 1 = fail. On GitHub Actions each failure is also an error annotation, and the
table goes to the job summary.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import tomllib
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ALLOWLIST = ROOT / ".github" / "security" / "audit-allowlist.toml"
OSV_URL = "https://api.osv.dev/v1/vulns/{id}"
FAILING = {"critical", "high", "unknown"}
SEVERITY_ORDER = ["critical", "high", "unknown", "moderate", "low", "info"]
MAX_EXCEPTION_DAYS = 90
ALLOW_KEYS = {"ecosystem", "package", "advisory", "reason", "reviewed_by", "reviewed_on", "expires"}


class GateError(Exception):
    """The gate cannot judge: a report or the allow-list is missing or malformed."""


@dataclass
class Finding:
    ecosystem: str                     # "pypi" | "npm"
    package: str
    advisory: str                      # the id the gate prints and the allow-list names
    severity: str                      # critical | high | moderate | low | info | unknown
    aliases: set[str] = field(default_factory=set)
    title: str = ""
    detail: str = ""                   # installed version or vulnerable range, fix if known
    allowed_by: dict | None = None

    @property
    def ids(self) -> set[str]:
        return {self.advisory, *self.aliases}


def norm_package(ecosystem: str, name: str) -> str:
    """PyPI names compare case-insensitively with -, _ and . equivalent (PEP 503)."""
    return re.sub(r"[-_.]+", "-", name).lower() if ecosystem == "pypi" else name


# --- npm audit -------------------------------------------------------------------------------
def npm_findings(report: dict) -> list[Finding]:
    """Advisories from `npm audit --json` (auditReportVersion 2). A package that is vulnerable
    only through another one (a string in `via`) adds no advisory of its own."""
    if "error" in report:
        err = report["error"]
        raise GateError(f"npm audit failed: {err.get('code', '')} {err.get('summary', err)}".strip())
    if report.get("auditReportVersion") != 2 or "vulnerabilities" not in report:
        raise GateError("npm audit report is not auditReportVersion 2 JSON")
    found: dict[tuple[str, str], Finding] = {}
    for entry in report["vulnerabilities"].values():
        for via in entry.get("via", []):
            if not isinstance(via, dict):
                continue
            url = via.get("url") or ""
            ghsa = url.rstrip("/").rsplit("/", 1)[-1] if "/advisories/" in url else ""
            advisory = ghsa or f"npm-{via.get('source')}"
            aliases = {f"npm-{via['source']}"} if via.get("source") and ghsa else set()
            fix = entry.get("fixAvailable")
            fix_text = "fix available" if fix is True else (
                f"fix: {fix.get('name')}@{fix.get('version')}" if isinstance(fix, dict) else "no fix yet")
            key = (via.get("name", entry["name"]), advisory)
            found[key] = Finding("npm", key[0], advisory, (via.get("severity") or "unknown").lower(),
                                 aliases, via.get("title", ""), f"{via.get('range', '')}; {fix_text}")
    return list(found.values())


# --- pip-audit -------------------------------------------------------------------------------
Fetch = Callable[[str], dict | None]


def osv_fetch(advisory_id: str) -> dict | None:
    """One OSV record, or None when it cannot be read (the caller treats that as unknown)."""
    req = urllib.request.Request(OSV_URL.format(id=advisory_id), headers={"User-Agent": "security-gate"})
    for _ in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return None
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            pass
    return None


def osv_severity(ids: set[str], fetch: Fetch) -> str:
    """The GHSA severity for any of these ids (following aliases), else "unknown"."""
    queue = sorted(ids, key=lambda i: not i.startswith("GHSA-"))
    seen: set[str] = set()
    while queue and len(seen) < 8:
        advisory_id = queue.pop(0)
        if advisory_id in seen:
            continue
        seen.add(advisory_id)
        record = fetch(advisory_id) or {}
        severity = str((record.get("database_specific") or {}).get("severity", "")).lower()
        if severity in {"critical", "high", "moderate", "medium", "low"}:
            return "moderate" if severity == "medium" else severity
        for alias in record.get("aliases", []):
            if alias in seen:
                continue
            if alias.startswith("GHSA-"):        # the record that carries the severity: try it next
                queue.insert(0, alias)
            else:
                queue.append(alias)
    return "unknown"


def summary_line(description: str) -> str:
    """The first line of prose in an advisory description (skipping '### Impact' headings)."""
    for line in (description or "").splitlines():
        line = " ".join(line.strip().strip("#").split())
        if line and line.lower() not in {"impact", "summary", "details", "description"}:
            return line[:117] + "..." if len(line) > 120 else line
    return ""


def pip_findings(report: dict, fetch: Fetch = osv_fetch) -> tuple[list[Finding], list[str]]:
    """Findings from `pip-audit --format json`, plus notes on packages pip-audit skipped. pip-audit
    can list one advisory twice (once per source database); those are merged."""
    if "dependencies" not in report:
        raise GateError("pip-audit report has no 'dependencies' (not --format json output?)")
    found: dict[tuple[str, str], Finding] = {}
    notes = []
    for dep in report["dependencies"]:
        if dep.get("skip_reason"):
            notes.append(f"pip-audit skipped {dep['name']}: {dep['skip_reason']}")
        for vuln in dep.get("vulns", []):
            key = (norm_package("pypi", dep["name"]), vuln["id"])
            if key in found:
                found[key].aliases |= set(vuln.get("aliases", []))
                continue
            fixes = ", ".join(vuln.get("fix_versions") or []) or "no fix yet"
            found[key] = Finding("pypi", dep["name"], vuln["id"], "unknown", set(vuln.get("aliases", [])),
                                 summary_line(vuln.get("description", "")),
                                 f"{dep['version']}; fixed in {fixes}")
    for finding in found.values():
        finding.severity = osv_severity(finding.ids, fetch)
        ghsa = sorted(a for a in finding.aliases if a.startswith("GHSA-"))
        if ghsa:                                    # the id most advisories and tools link to
            finding.detail += f"; {ghsa[0]}"
    return list(found.values()), notes


# --- the allow-list --------------------------------------------------------------------------
def load_allowlist(path: Path, today: dt.date) -> list[dict]:
    """Validated entries. Any malformed or expired entry is an error: the gate fails on it."""
    if not path.is_file():
        raise GateError(f"allow-list not found: {path}")
    try:
        entries = tomllib.loads(path.read_text(encoding="utf-8")).get("allow", [])
    except tomllib.TOMLDecodeError as exc:
        raise GateError(f"allow-list is not valid TOML: {exc}") from exc
    problems = []
    for n, entry in enumerate(entries, 1):
        where = f"allow-list entry {n} ({entry.get('package', '?')} {entry.get('advisory', '?')})"
        missing = ALLOW_KEYS - entry.keys()
        if missing:
            problems.append(f"{where}: missing {', '.join(sorted(missing))}")
            continue
        if entry["ecosystem"] not in {"pypi", "npm"}:
            problems.append(f"{where}: ecosystem must be pypi or npm")
        if not all(isinstance(entry[k], dt.date) for k in ("reviewed_on", "expires")):
            problems.append(f"{where}: reviewed_on and expires must be TOML dates (2026-12-09)")
            continue
        if not str(entry["reason"]).strip() or not str(entry["reviewed_by"]).strip():
            problems.append(f"{where}: reason and reviewed_by must not be empty")
        span = (entry["expires"] - entry["reviewed_on"]).days
        if not 0 < span <= MAX_EXCEPTION_DAYS:
            problems.append(f"{where}: expires must be 1-{MAX_EXCEPTION_DAYS} days after reviewed_on")
        if entry["expires"] < today:
            problems.append(f"{where}: expired on {entry['expires']}; re-review it or fix the dependency")
    if problems:
        raise GateError("\n".join(problems))
    return entries


def apply_allowlist(findings: list[Finding], entries: list[dict]) -> list[dict]:
    """Mark allowed findings; return the entries that matched nothing."""
    used = set()
    for finding in findings:
        for n, entry in enumerate(entries):
            if (entry["ecosystem"] == finding.ecosystem
                    and norm_package(finding.ecosystem, entry["package"]) == norm_package(finding.ecosystem, finding.package)
                    and entry["advisory"] in finding.ids):
                finding.allowed_by = entry
                used.add(n)
                break
    return [e for n, e in enumerate(entries) if n not in used]


# --- the verdict -----------------------------------------------------------------------------
def judge(findings: list[Finding]) -> list[Finding]:
    """The findings that fail the gate."""
    return [f for f in findings if f.severity in FAILING and f.allowed_by is None]


def _rank(f: Finding) -> tuple:
    return (SEVERITY_ORDER.index(f.severity) if f.severity in SEVERITY_ORDER else 0, f.ecosystem, f.package)


def render(findings: list[Finding], failing: list[Finding], unused: list[dict], notes: list[str]) -> str:
    lines = ["## Dependency audit", ""]
    if not findings:
        lines.append("No known vulnerabilities in the production dependencies.")
    else:
        lines += ["| Result | Severity | Ecosystem | Package | Advisory | Detail |", "|---|---|---|---|---|---|"]
        for f in sorted(findings, key=_rank):
            result = ("**FAIL**" if f in failing else
                      f"allowed until {f.allowed_by['expires']}" if f.allowed_by else "listed")
            lines.append(f"| {result} | {f.severity} | {f.ecosystem} | {f.package} | {f.advisory} | "
                         f"{f.title.replace('|', '/')} ({f.detail}) |")
    for entry in unused:
        lines.append(f"\nUnused allow-list entry: {entry['ecosystem']} {entry['package']} {entry['advisory']}"
                     " (matches no current finding; remove it).")
    lines += [f"\nNote: {n}" for n in notes]
    verdict = (f"FAIL: {len(failing)} high, critical or unrated finding(s) are not on the reviewed allow-list."
               if failing else "PASS: no unreviewed high or critical findings.")
    return "\n".join(lines + ["", verdict, ""])


def run(pip_report: Path | None, npm_report: Path | None, allowlist: Path,
        today: dt.date, fetch: Fetch = osv_fetch) -> tuple[int, str, list[Finding]]:
    def read(path: Path, what: str) -> dict:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            raise GateError(f"{what} report not found: {path} (did the scanner run?)") from None
        except json.JSONDecodeError as exc:
            raise GateError(f"{what} report is not JSON: {path}: {exc}") from None

    findings, notes = [], []
    if pip_report is not None:
        pip, skipped = pip_findings(read(pip_report, "pip-audit"), fetch)
        findings += pip
        notes += skipped
    if npm_report is not None:
        findings += npm_findings(read(npm_report, "npm audit"))
    unused = apply_allowlist(findings, load_allowlist(allowlist, today))
    failing = judge(findings)
    return (1 if failing else 0), render(findings, failing, unused, notes), failing


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--pip", type=Path, help="pip-audit --format json report")
    parser.add_argument("--npm", type=Path, help="npm audit --omit=dev --json report")
    parser.add_argument("--allowlist", type=Path, default=DEFAULT_ALLOWLIST)
    args = parser.parse_args(argv)
    if args.pip is None and args.npm is None:
        parser.error("give --pip, --npm or both")
    if hasattr(sys.stdout, "reconfigure"):          # advisory text is UTF-8; a Windows console is not
        sys.stdout.reconfigure(errors="replace")
    on_actions = os.getenv("GITHUB_ACTIONS") == "true"
    try:
        code, text, failing = run(args.pip, args.npm, args.allowlist, dt.date.today())
    except GateError as exc:
        for line in str(exc).splitlines():
            print(f"::error title=security gate::{line}" if on_actions else f"ERROR: {line}")
        return 1
    print(text)
    if on_actions:
        for f in failing:
            print(f"::error title={f.severity} {f.ecosystem} {f.package}::{f.advisory} {f.title} ({f.detail})")
        if os.getenv("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
                summary.write(text + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
