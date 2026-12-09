"""The dependency audit gate (scripts/security_gate.py) and the reviewed allow-lists in .github/security/."""
import datetime as dt
import importlib.util
import json
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("security_gate", ROOT / "scripts" / "security_gate.py")
gate = importlib.util.module_from_spec(_spec)
sys.modules["security_gate"] = gate          # dataclasses look their module up there
_spec.loader.exec_module(gate)

TODAY = dt.date(2026, 12, 9)

# OSV records, as api.osv.dev returns them (trimmed): a PYSEC record points at its GHSA alias,
# and only the GHSA record carries a severity.
OSV = {
    "PYSEC-1": {"id": "PYSEC-1", "aliases": ["GHSA-high-0001"]},
    "GHSA-high-0001": {"id": "GHSA-high-0001", "database_specific": {"severity": "HIGH"}},
    "GHSA-mod-0002": {"id": "GHSA-mod-0002", "database_specific": {"severity": "MODERATE"}},
    "GHSA-crit-0003": {"id": "GHSA-crit-0003", "database_specific": {"severity": "CRITICAL"}},
}


def fetch(advisory_id):
    return OSV.get(advisory_id)


def pip_report(*deps):
    return {"dependencies": list(deps), "fixes": []}


def dep(name, version, *vulns):
    return {"name": name, "version": version,
            "vulns": [{"id": v, "aliases": a, "fix_versions": ["9.9"], "description": "### Impact\n\nBad thing."}
                      for v, a in vulns]}


def npm_report(**vulnerabilities):
    return {"auditReportVersion": 2, "vulnerabilities": vulnerabilities, "metadata": {}}


def npm_vuln(name, *via, fix=True):
    return {"name": name, "severity": "high", "via": list(via), "fixAvailable": fix}


def advisory(name, ghsa, severity, source=1):
    return {"source": source, "name": name, "dependency": name, "title": f"{name} issue",
            "url": f"https://github.com/advisories/{ghsa}", "severity": severity, "range": "<2.0.0"}


def write(tmp_path, name, data):
    path = tmp_path / name
    path.write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8")
    return path


def allowlist(tmp_path, *entries):
    body = "allow = []\n" if not entries else ""
    for e in entries:
        body += "[[allow]]\n" + "".join(
            f"{k} = {v.isoformat() if isinstance(v, dt.date) else json.dumps(v)}\n" for k, v in e.items())
    return write(tmp_path, "allow.toml", body)


def entry(**overrides):
    base = {"ecosystem": "pypi", "package": "urllib3", "advisory": "GHSA-high-0001",
            "reason": "Reviewed: not reachable.", "reviewed_by": "reviewer",
            "reviewed_on": dt.date(2026, 12, 1), "expires": dt.date(2027, 2, 1)}
    return base | overrides


def run(tmp_path, pip=None, npm=None, allow=None):
    allow = allow or allowlist(tmp_path)
    return gate.run(write(tmp_path, "pip.json", pip) if pip is not None else None,
                    write(tmp_path, "npm.json", npm) if npm is not None else None,
                    allow, TODAY, fetch)


# --- severities and the verdict ---------------------------------------------------------------
def test_clean_reports_pass(tmp_path):
    code, text, failing = run(tmp_path, pip=pip_report(dep("fastapi", "0.143.5")), npm=npm_report())
    assert code == 0 and failing == [] and "PASS" in text


def test_pip_severity_follows_the_alias_to_the_github_advisory(tmp_path):
    code, text, failing = run(tmp_path, pip=pip_report(dep("urllib3", "1.26.4", ("PYSEC-1", []))))
    assert code == 1 and [(f.advisory, f.severity) for f in failing] == [("PYSEC-1", "high")]
    assert "Bad thing." in text and "### Impact" not in text


def test_moderate_and_low_are_listed_not_failed(tmp_path):
    code, text, failing = run(tmp_path,
                              pip=pip_report(dep("jinja2", "2.11.2", ("PYSEC-2", ["GHSA-mod-0002"]))),
                              npm=npm_report(vite=npm_vuln("vite", advisory("vite", "GHSA-low-0004", "low"))))
    assert code == 0 and failing == []
    assert "| listed | moderate | pypi | jinja2 |" in text and "| listed | low | npm | vite |" in text


def test_unrated_advisory_fails_closed(tmp_path):
    """No severity anywhere (or OSV unreachable): unknown, and unknown fails."""
    code, _, failing = run(tmp_path, pip=pip_report(dep("somepkg", "1.0", ("PYSEC-404", []))))
    assert code == 1 and failing[0].severity == "unknown"


def test_pip_duplicates_from_two_databases_are_merged(tmp_path):
    report = pip_report(dep("urllib3", "1.26.4", ("PYSEC-1", ["GHSA-high-0001"]), ("PYSEC-1", ["CVE-1"])))
    _, _, failing = run(tmp_path, pip=report)
    assert len(failing) == 1 and failing[0].aliases == {"GHSA-high-0001", "CVE-1"}


def test_npm_counts_each_advisory_once_and_ignores_transitive_pointers(tmp_path):
    report = npm_report(
        a=npm_vuln("a", advisory("a", "GHSA-crit-0003", "critical", 7)),
        b=npm_vuln("b", "a"),                                  # vulnerable only through a
        c=npm_vuln("c", advisory("a", "GHSA-crit-0003", "critical", 7), "a"))
    code, _, failing = run(tmp_path, npm=report)
    assert code == 1 and [(f.package, f.advisory, f.severity) for f in failing] == [("a", "GHSA-crit-0003", "critical")]
    assert failing[0].aliases == {"npm-7"}


# --- reports that cannot be judged -------------------------------------------------------------
def test_missing_report_fails(tmp_path):
    with pytest.raises(gate.GateError, match="did the scanner run"):
        gate.run(tmp_path / "absent.json", None, allowlist(tmp_path), TODAY, fetch)


def test_npm_error_report_fails(tmp_path):
    with pytest.raises(gate.GateError, match="npm audit failed: ENOLOCK"):
        run(tmp_path, npm={"error": {"code": "ENOLOCK", "summary": "no lockfile"}})


def test_unexpected_report_shapes_fail(tmp_path):
    with pytest.raises(gate.GateError):
        run(tmp_path, pip={"something": "else"})
    with pytest.raises(gate.GateError):
        run(tmp_path, npm={"auditReportVersion": 1, "advisories": {}})
    with pytest.raises(gate.GateError, match="not JSON"):
        gate.run(write(tmp_path, "bad.json", "pip-audit: error"), None, allowlist(tmp_path), TODAY, fetch)


# --- the allow-list ------------------------------------------------------------------------------
def test_reviewed_entry_allows_a_high_finding_by_alias_and_normalised_name(tmp_path):
    allow = allowlist(tmp_path, entry(package="URLLib3"))
    code, text, failing = run(tmp_path, pip=pip_report(dep("urllib3", "1.26.4", ("PYSEC-1", ["GHSA-high-0001"]))),
                              allow=allow)
    assert code == 0 and failing == [] and "allowed until 2027-02-01" in text


def test_entry_for_another_package_or_ecosystem_does_not_match(tmp_path):
    allow = allowlist(tmp_path, entry(package="requests"), entry(ecosystem="npm"))
    code, text, _ = run(tmp_path, pip=pip_report(dep("urllib3", "1.26.4", ("PYSEC-1", ["GHSA-high-0001"]))),
                        allow=allow)
    assert code == 1 and text.count("Unused allow-list entry") == 2


@pytest.mark.parametrize("bad, message", [
    (entry(expires=dt.date(2026, 12, 8)), "expired on 2026-12-08"),
    (entry(expires=dt.date(2027, 6, 1)), "1-90 days"),
    (entry(reason="  "), "must not be empty"),
    (entry(ecosystem="maven"), "pypi or npm"),
    ({k: v for k, v in entry().items() if k != "reviewed_by"}, "missing reviewed_by"),
    (entry(expires="soon"), "TOML dates"),
])
def test_malformed_or_expired_entries_fail_the_gate(tmp_path, bad, message):
    with pytest.raises(gate.GateError, match=message):
        run(tmp_path, pip=pip_report(), allow=allowlist(tmp_path, bad))


def test_the_committed_allow_list_is_valid_today():
    gate.load_allowlist(gate.DEFAULT_ALLOWLIST, dt.date.today())


def test_the_committed_secret_scan_exceptions_are_fingerprints_with_a_review_note():
    """Each block of fingerprints sits under a '# Reviewed YYYY-MM-DD: why' note."""
    lines = (ROOT / ".github" / "security" / "gitleaks-ignore").read_text(encoding="utf-8").splitlines()
    fingerprint = re.compile(r"^[0-9a-f]{40}:[^:]+:[a-z0-9-]+:\d+$")
    reviewed = re.compile(r"^# Reviewed \d{4}-\d{2}-\d{2}: \S")
    noted = False
    for line in lines:
        if not line.strip():
            noted = False                          # a blank line ends a reviewed block
        elif reviewed.match(line):
            noted = True
        elif not line.startswith("#"):
            assert fingerprint.match(line), line
            assert noted, f"{line} has no '# Reviewed <date>: ...' note above it"


def test_command_line_exit_codes(tmp_path, capsys, monkeypatch):
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)       # the same output on CI and locally
    allow = str(allowlist(tmp_path))
    clean = write(tmp_path, "clean.json", pip_report(dep("fastapi", "0.143.5")))
    assert gate.main(["--pip", str(clean), "--allowlist", allow]) == 0
    assert gate.main(["--pip", str(tmp_path / "absent.json"), "--allowlist", allow]) == 1
    assert "ERROR: pip-audit report not found" in capsys.readouterr().out


def test_on_github_actions_errors_are_annotations_and_the_table_is_the_job_summary(tmp_path, capsys, monkeypatch):
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    allow = str(allowlist(tmp_path))
    assert gate.main(["--pip", str(tmp_path / "absent.json"), "--allowlist", allow]) == 1
    assert "::error title=security gate::pip-audit report not found" in capsys.readouterr().out
    clean = write(tmp_path, "clean.json", pip_report(dep("fastapi", "0.143.5")))
    assert gate.main(["--pip", str(clean), "--allowlist", allow]) == 0
    assert "PASS: no unreviewed high or critical findings." in summary.read_text(encoding="utf-8")
