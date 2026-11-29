"""Packaging contracts: the Dockerfile, docker-compose.yml, .env.example and the baked results
stay consistent with the code and CI (they are not exercised by the other tests)."""
import json
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def _getenv_names() -> set[str]:
    names = {"LIVE_SIM"}                     # read through config.LIVE_SIM_ENV
    for p in (ROOT / "src").rglob("*.py"):
        names |= set(re.findall(r'os\.getenv\(\s*"([A-Z_]+)"', p.read_text(encoding="utf-8")))
    return names


def test_env_example_documents_every_variable_the_code_reads():
    env = (ROOT / ".env.example").read_text(encoding="utf-8")
    documented = set(re.findall(r"^#?\s*([A-Z][A-Z0-9_]+)=", env, re.M))
    assert _getenv_names() - documented == set()
    assert {"POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"} <= documented


def test_dockerfile_matches_ci_python_runs_non_root_and_bakes_the_full_run():
    docker = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    python = (ROOT / ".python-version").read_text().strip()
    assert f"FROM python:{python}-slim" in docker
    assert re.search(r"^USER (?!root)\S+", docker, re.M), "the image must not run as root"
    assert "HEALTHCHECK" in docker and "deploy/healthcheck.py" in docker
    assert "COPY outputs/results.json outputs/results.json" in docker
    ignore = (ROOT / ".dockerignore").read_text(encoding="utf-8").splitlines()
    assert "!outputs/results.json" in ignore and "outputs" not in ignore


def test_the_committed_results_are_the_full_run():
    meta = json.loads((ROOT / "outputs" / "results.json").read_text(encoding="utf-8"))["meta"]
    assert meta["quick"] is False and meta["n"] >= 20000


def test_compose_takes_secrets_from_env_and_has_health_and_restart():
    compose = yaml.safe_load((ROOT / "docker-compose.yml").read_text(encoding="utf-8"))
    for name, svc in compose["services"].items():
        assert svc.get("env_file") == ".env", name
        assert svc.get("restart") == "unless-stopped", name
        assert "healthcheck" in svc, name
    text = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    assert "POSTGRES_PASSWORD:" not in text, "no secret values in the compose file"
    assert "pgdata" in compose["volumes"]
    assert compose["services"]["db"]["volumes"] == ["pgdata:/var/lib/postgresql/data"]
    assert compose["services"]["app"]["depends_on"]["db"]["condition"] == "service_healthy"


def test_start_script_and_shell_files_keep_lf_endings():
    attrs = (ROOT / ".gitattributes").read_text(encoding="utf-8")
    assert re.search(r"^\*\.sh\s+text\s+eol=lf", attrs, re.M)
    assert b"\r\n" not in (ROOT / "deploy" / "start.sh").read_bytes()
