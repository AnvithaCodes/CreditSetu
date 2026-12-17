"""Economic monitoring using the same official snapshots as the public indicators."""

from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlsplit

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from .core import STAFF_ROLES, Base, SessionLocal, User, audit, current_user, get_db
from .intelligence import FEED, INDICATORS, indicators, last_refresh_report, news, refresh_public

router = APIRouter(tags=["economic newsroom"])


def utcnow():
    return datetime.now(timezone.utc)


def as_utc(value):
    if not value:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


class Bookmark(Base):
    __tablename__ = "platform_news_bookmarks"
    __table_args__ = (UniqueConstraint("user_id", "source_url", name="news_bookmark_per_account"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    source_url: Mapped[str] = mapped_column(String(500))
    title: Mapped[str] = mapped_column(String(500))
    publication_date: Mapped[str | None] = mapped_column(String(80))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Watchlist(Base):
    __tablename__ = "platform_news_watchlists"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    keyword: Mapped[str] = mapped_column(String(80))
    category: Mapped[str] = mapped_column(String(32))


class RefreshRun(Base):
    __tablename__ = "platform_economic_refresh_runs"
    id: Mapped[int] = mapped_column(primary_key=True)
    actor_id: Mapped[int] = mapped_column(ForeignKey("platform_users.id"), index=True)
    status: Mapped[str] = mapped_column(String(32), default="running")
    # Exactly one active run across workspaces and worker processes; completed rows store NULL.
    active_slot: Mapped[int | None] = mapped_column(Integer, unique=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error_text: Mapped[str] = mapped_column(Text, default="")


class BookmarkInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_url: str = Field(min_length=8, max_length=500)


class WatchlistInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=2, max_length=80)
    keyword: str = Field(default="", max_length=80)
    category: str = Field(default="all", max_length=32)


NEWS_CATEGORIES = {
    "lending": "lending credit loan securitisation guarantee exposure",
    "payments": "payment settlement wallet upi prepaid remittance",
    "prudential": "capital liquidity prudential risk banks banking",
    "compliance": "uapa sanctions kyc compliance fincrime aml reporting",
    "market": "market repo monetary interest rates bond index",
}


def categorize(title):
    tokens = {word.strip(".,()/:–-'’").casefold() for word in title.split()}
    for category, terms in NEWS_CATEGORIES.items():
        if tokens.intersection(terms.split()):
            return category
    return "other"


@router.get("/newsroom/feed")
def categorized_feed():
    snapshot = news()
    seen = set()
    entries = []
    for entry in snapshot["entries"]:
        url = entry.get("url") or ""
        parsed = urlsplit(url)
        if parsed.scheme != "https" or not parsed.hostname or not (
            parsed.hostname == "rbi.org.in" or parsed.hostname.endswith(".rbi.org.in")
        ):
            continue
        title = entry.get("title") or "RBI notification"
        if url in seen:
            continue
        seen.add(url)
        entries.append({**entry, "title": title, "category": categorize(title)})
    return {**snapshot, "entries": entries}


@router.get("/newsroom/observations/{series_id}/{period}")
def observation(series_id: str, period: int):
    if not 1900 <= period <= date.today().year or series_id not in INDICATORS:
        raise HTTPException(404, "Indicator observation not found")
    for source in indicators():
        if source["id"] != series_id:
            continue
        point = next((p for p in source["points"] if p["period"] == str(period)), None)
        if point is not None:
            return {
                "series": series_id, "title": source["title"], "period": period,
                "value": point["value"], "unit": "percent", "source_url": source["url"],
                "retrieved": source["retrieved"], "sha256": source.get("sha256"),
            }
    raise HTTPException(404, "No reported observation for that year")


def snapshot_health(name, source_url, retrieved, count, latest, review_after_days):
    try:
        observed = as_utc(datetime.fromisoformat(retrieved)) if retrieved else None
    except (TypeError, ValueError):
        observed = None
    age_days = max(0, (utcnow() - observed).total_seconds() / 86400) if observed else None
    freshness = (
        "unavailable" if age_days is None or not count
        else "refresh_due" if age_days >= review_after_days
        else "available"
    )
    return {
        "name": name, "source_url": source_url, "retrieved": retrieved, "count": count,
        "latest": latest, "freshness": freshness, "review_after_days": review_after_days,
    }


def health_entries():
    feed = categorized_feed()
    entries = feed["entries"]
    health = [snapshot_health(
        "Reserve Bank of India notifications", FEED, feed["retrieved"], len(entries),
        entries[0].get("date") if entries else None, 2,
    )]
    by_id = {dataset["id"]: dataset for dataset in indicators()}
    for series_id, name in INDICATORS.items():
        dataset = by_id.get(series_id, {})
        points = dataset.get("points") or []
        health.append(snapshot_health(
            name, dataset.get("url") or f"https://data.worldbank.org/indicator/{series_id}",
            dataset.get("retrieved"), len(points), points[-1]["period"] if points else None, 35,
        ))
    return health


def job_view(run):
    status = run.status
    if status == "running" and run.started_at and as_utc(run.started_at) < utcnow() - timedelta(minutes=10):
        status = "interrupted"
    return {
        "id": run.id, "started_at": as_utc(run.started_at), "finished_at": as_utc(run.finished_at),
        "status": status, "errors": run.error_text.splitlines(),
    }


@router.get("/newsroom/source-health")
def get_source_health(db=Depends(get_db)):
    jobs = db.scalars(select(RefreshRun).order_by(RefreshRun.id.desc()).limit(8))
    return {
        "sources": health_entries(), "jobs": [job_view(run) for run in jobs],
        # The newest attempt, source by source, so a failed refresh explains itself on the page.
        "last_attempt": last_refresh_report(),
    }


def execute_refresh(job_id):
    try:
        report = []
        failures = refresh_public(report)
        reached = sum(1 for item in report if item["ok"])
        status = "complete" if not failures else ("partial" if reached else "failed")
    except Exception as exc:
        # Internal file/encoding errors and interrupted writes never erase the last snapshot.
        failures = [f"The source refresh did not finish ({exc.__class__.__name__}). "
                    "Last saved observations are still available."]
        status = "failed"
    with SessionLocal() as db:
        db.execute(
            update(RefreshRun).where(RefreshRun.id == job_id, RefreshRun.status == "running")
            .values(
                status=status, error_text="\n".join(failures), finished_at=utcnow(), active_slot=None,
            )
        )
        db.commit()


@router.post("/newsroom/refresh", status_code=202)
def schedule_refresh(tasks: BackgroundTasks, db=Depends(get_db), user=Depends(current_user)):
    # Bank staff (officer, supervisor, compliance, admin) may pull the latest official sources;
    # the cooldown, the single active run and the audit entry below still apply to everyone.
    if user.role not in STAFF_ROLES:
        raise HTTPException(403, "Only bank staff can refresh the official sources")
    now = utcnow()
    db.execute(
        update(RefreshRun).where(RefreshRun.status == "running", RefreshRun.started_at < now - timedelta(minutes=10))
        .values(
            active_slot=None, status="failed", finished_at=now,
            error_text="The worker did not finish within ten minutes.",
        )
    )
    latest = db.scalar(select(RefreshRun).order_by(RefreshRun.id.desc()).limit(1))
    if latest and as_utc(latest.started_at) > now - timedelta(minutes=2):
        raise HTTPException(429, "The source refresh has a two-minute cooldown")
    run = RefreshRun(actor_id=user.id, active_slot=1)
    db.add(run)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "A source refresh is already active") from exc
    audit(db, user, "source_refresh_requested", "economic_refresh", run.id, None)
    db.commit()
    tasks.add_task(execute_refresh, run.id)
    return job_view(run)


def bookmark_view(row):
    return {
        "id": row.id, "url": row.source_url, "title": row.title,
        "date": row.publication_date, "category": categorize(row.title),
        "saved_at": as_utc(row.created_at),
    }


@router.get("/newsroom/bookmarks")
def list_bookmarks(db=Depends(get_db), user=Depends(current_user)):
    rows = db.scalars(
        select(Bookmark).where(Bookmark.user_id == user.id).order_by(Bookmark.id.desc()).limit(200)
    )
    return [bookmark_view(row) for row in rows]


@router.post("/newsroom/bookmarks", status_code=201)
def bookmark_article(payload: BookmarkInput, db=Depends(get_db), user=Depends(current_user)):
    existing = db.scalar(
        select(Bookmark).where(Bookmark.user_id == user.id, Bookmark.source_url == payload.source_url)
    )
    if existing:
        return bookmark_view(existing)
    article = next((entry for entry in categorized_feed()["entries"] if entry["url"] == payload.source_url), None)
    if article is None:
        raise HTTPException(422, "Choose a notice in the current official feed")
    row = Bookmark(
        user_id=user.id, source_url=article["url"], title=article["title"][:500],
        publication_date=(article.get("date") or "")[:80],
    )
    db.add(row)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Notice is already bookmarked") from exc
    return bookmark_view(row)


@router.delete("/newsroom/bookmarks/{record_id}", status_code=204)
def remove_bookmark(record_id: int, db=Depends(get_db), user=Depends(current_user)):
    row = db.get(Bookmark, record_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(404, "Bookmark not found")
    db.delete(row)
    db.commit()


def watchlist_view(row):
    return {"id": row.id, "name": row.name, "keyword": row.keyword, "category": row.category}


@router.get("/newsroom/watchlists")
def list_watchlists(db=Depends(get_db), user=Depends(current_user)):
    rows = db.scalars(
        select(Watchlist).where(Watchlist.user_id == user.id).order_by(Watchlist.name).limit(100)
    )
    return [watchlist_view(row) for row in rows]


@router.post("/newsroom/watchlists", status_code=201)
def add_watchlist(payload: WatchlistInput, db=Depends(get_db), user=Depends(current_user)):
    if payload.category not in {"all", "other"} | NEWS_CATEGORIES.keys():
        raise HTTPException(422, "Unknown notice topic")
    row = Watchlist(user_id=user.id, **payload.model_dump())
    db.add(row)
    db.commit()
    return watchlist_view(row)


@router.delete("/newsroom/watchlists/{record_id}", status_code=204)
def remove_watchlist(record_id: int, db=Depends(get_db), user=Depends(current_user)):
    row = db.get(Watchlist, record_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(404, "Watchlist not found")
    db.delete(row)
    db.commit()

