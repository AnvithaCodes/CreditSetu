"""The official-source refresh: per-source results, retries and honest failure messages."""
import json
from urllib.error import HTTPError, URLError

import pytest

from src.platform_app import intelligence, newsroom

RSS = (b"<rss><channel><item><title>Digital lending notice</title>"
       b"<link>https://www.rbi.org.in/scripts/NotificationUser.aspx?Id=1</link>"
       b"<pubDate>Wed, 16 Dec 2026 10:00:00</pubDate></item></channel></rss>")
WB = json.dumps([{"page": 1}, [{"date": "2025", "value": 4.1}, {"date": "2024", "value": 5.0}]]).encode()


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(intelligence, "DATA", tmp_path)
    return tmp_path


def serve(monkeypatch, rbi=RSS, world_bank=WB):
    def fake(url, limit=8_000_000, retries=1):
        body = rbi if "rbi.org.in" in url else world_bank
        if isinstance(body, Exception):
            raise body
        return body
    monkeypatch.setattr(intelligence, "fetch", fake)


def test_every_source_succeeding_updates_both_snapshots(data_dir, monkeypatch):
    serve(monkeypatch)
    report = []
    assert intelligence.refresh_public(report) == []
    assert len(report) == 4 and all(item["ok"] for item in report)
    assert json.loads((data_dir / "news.json").read_text())["entries"][0]["title"] == "Digital lending notice"
    assert intelligence.last_refresh_report()["sources"] == report


def test_a_blocked_rbi_feed_keeps_the_last_snapshot_and_says_why(data_dir, monkeypatch):
    (data_dir / "news.json").write_text(json.dumps({"url": intelligence.FEED, "retrieved": "2026-11-27T08:11:02+00:00",
                                                    "entries": [{"title": "Old", "url": "https://www.rbi.org.in/x", "date": ""}]}))
    serve(monkeypatch, rbi=HTTPError(intelligence.FEED, 403, "Forbidden", {}, None))
    report = []
    failures = intelligence.refresh_public(report)
    assert any("Reserve Bank" in f and "403" in f for f in failures)
    assert [i["ok"] for i in report if i["id"] == "rbi-feed"] == [False]
    # Old notices are untouched, and the indicators still refreshed.
    assert json.loads((data_dir / "news.json").read_text())["retrieved"].startswith("2026-11-27")
    assert (data_dir / "economic.json").exists()


def test_a_timeout_is_reported_in_plain_words(data_dir, monkeypatch):
    serve(monkeypatch, rbi=URLError(TimeoutError()), world_bank=URLError(TimeoutError()))
    failures = intelligence.refresh_public([])
    assert len(failures) == 4 and all("No answer within" in f for f in failures)


def test_garbled_feed_is_not_stored(data_dir, monkeypatch):
    serve(monkeypatch, rbi=b"<html>blocked</html")
    failures = intelligence.refresh_public([])
    assert any("not a valid RSS" in f for f in failures)
    assert not (data_dir / "news.json").exists()


def test_fetch_retries_once_with_the_same_honest_agent(monkeypatch):
    seen = []

    class Reply:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self, n): return b"ok"

    def fake_urlopen(request, timeout):
        seen.append(request.get_header("User-agent"))
        if len(seen) == 1:
            raise HTTPError(request.full_url, 403, "Forbidden", {}, None)
        return Reply()

    monkeypatch.setattr(intelligence, "urlopen", fake_urlopen)
    monkeypatch.setattr(intelligence.time, "sleep", lambda s: None)
    assert intelligence.fetch("https://example.org/") == b"ok"
    assert len(seen) == 2 and all("CreditSetu" in agent for agent in seen)  # retried, never disguised


def test_fetch_does_not_retry_a_missing_page(monkeypatch):
    calls = []

    def fake_urlopen(request, timeout):
        calls.append(1)
        raise HTTPError(request.full_url, 404, "Not Found", {}, None)

    monkeypatch.setattr(intelligence, "urlopen", fake_urlopen)
    with pytest.raises(HTTPError):
        intelligence.fetch("https://example.org/missing")
    assert len(calls) == 1


def test_run_status_is_failed_when_no_source_answers(platform_client, data_dir, monkeypatch):
    from src.platform_app import core
    monkeypatch.setattr(newsroom, "SessionLocal", core.SessionLocal)
    serve(monkeypatch, rbi=URLError("down"), world_bank=URLError("down"))
    platform_client.login_as("compliance")
    r = platform_client.post("/api/platform/newsroom/refresh")
    assert r.status_code == 202, r.text
    health = platform_client.get("/api/platform/newsroom/source-health").json()
    assert health["jobs"][0]["status"] == "failed"
    assert health["last_attempt"]["sources"] and not any(s["ok"] for s in health["last_attempt"]["sources"])
