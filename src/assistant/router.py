"""FastAPI router for Setu Copilot (`/api/assistant`)."""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from src import config
from src.api.deps import FORBIDDEN, UNAUTHENTICATED, current_user, require
from src.api.service import ScoringService, get_service
from src.assistant import config as assistant_config
from src.assistant.lite import DEFAULT_SUGGESTIONS
from src.assistant.llm import generate_copilot_turn, get_llm_client
from src.assistant.officer import build_officer_case_copilot
from src.assistant.safety import MAX_USER_MESSAGE_CHARS, rate_limiter
from src.assistant.tools import ToolContext, tool_get_consent_status, tool_get_my_result
from src.db.models import AssistantConversation, AssistantMessage, User
from src.db.session import get_db

router = APIRouter(prefix="/assistant", tags=["assistant"])

Lang = Literal["en", "hing", "hi", "ta", "te", "kn", "mr"]


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conversation_id: Optional[str] = Field(None, max_length=26)
    message: str = Field(..., min_length=1, max_length=MAX_USER_MESSAGE_CHARS)
    language: Lang = "en"


class FeedbackIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    feedback: Optional[Literal["up", "down"]] = None


class PreferencesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    opt_in: bool


class OfficerCopilotIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    applicant_id: str = Field(..., max_length=26)


def _now():
    return datetime.now(timezone.utc)


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"


def _serialize_message(m: AssistantMessage) -> dict[str, Any]:
    return {
        "id": m.id,
        "conversation_id": m.conversation_id,
        "role": m.role,
        "content": m.content,
        "cards": m.cards or [],
        "sources": m.sources or [],
        "actions": m.actions or [],
        "suggestions": m.suggestions or [],
        "mode": m.mode,
        "ai_generated": bool(m.ai_generated),
        "feedback": m.feedback,
        "created_at": m.created_at,
    }


def _serialize_conversation(c: AssistantConversation, include_messages: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": c.id,
        "title": c.title,
        "language": c.language,
        "created_at": c.created_at,
        "updated_at": c.updated_at,
        "message_count": len(c.messages),
    }
    if include_messages:
        out["messages"] = [_serialize_message(m) for m in c.messages]
    return out


@router.get("/preferences", summary="Setu Copilot opt-in and mode status", responses={401: UNAUTHENTICATED})
def get_preferences(user: User = Depends(current_user)):
    opt_in = True if user.assistant_opt_in is None else bool(user.assistant_opt_in)
    live = get_llm_client() is not None
    return {
        "opt_in": opt_in,
        "ai_available": live,
        "mode": "llm" if live else "lite",
        "model": assistant_config.active_model() if live else "lite-local",
    }


@router.put("/preferences", summary="Toggle Setu Copilot opt-in", responses={401: UNAUTHENTICATED})
def update_preferences(req: PreferencesIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    user.assistant_opt_in = bool(req.opt_in)
    db.add(user)
    db.commit()
    live = get_llm_client() is not None
    return {
        "opt_in": bool(user.assistant_opt_in),
        "ai_available": live,
        "mode": "llm" if live else "lite",
        "model": assistant_config.active_model() if live else "lite-local",
    }


@router.get("/suggestions", summary="Contextual quick-reply suggestions & live context summary",
            responses={401: UNAUTHENTICATED})
def suggestions(
    language: Lang = "en",
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    svc: ScoringService = Depends(get_service),
):
    ctx = ToolContext(db=db, user=user, svc=svc, language=language)
    res = tool_get_my_result(ctx)
    consent = tool_get_consent_status(ctx)
    return {
        "suggestions": DEFAULT_SUGGESTIONS.get(language, DEFAULT_SUGGESTIONS["en"]),
        "context": {
            "has_result": bool(res.get("has_result")),
            "decision": res.get("decision"),
            "verdict": res.get("verdict"),
            "range": res.get("range"),
            "thresholds": res.get("thresholds"),
            "model_version": res.get("model_version"),
            "scored_at": res.get("scored_at"),
            "consent": consent.get("purposes"),
            "mode": "llm" if get_llm_client() is not None else "lite",
        },
    }


@router.get("/conversations", summary="List signed-in user's Setu Copilot conversations",
            responses={401: UNAUTHENTICATED})
def list_conversations(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = (
        db.query(AssistantConversation)
        .filter(AssistantConversation.user_id == user.id)
        .order_by(AssistantConversation.updated_at.desc())
        .limit(50)
        .all()
    )
    return [_serialize_conversation(c) for c in rows]


@router.get("/conversations/{conv_id}", summary="Read one Setu Copilot conversation",
            responses={401: UNAUTHENTICATED, 404: {"description": "Conversation not found"}})
def get_conversation(conv_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    conv = (
        db.query(AssistantConversation)
        .filter(AssistantConversation.id == conv_id, AssistantConversation.user_id == user.id)
        .first()
    )
    if conv is None:
        raise HTTPException(404, "Conversation not found")
    return _serialize_conversation(conv, include_messages=True)


@router.delete("/conversations/{conv_id}", status_code=204, summary="Delete one conversation owned by the user",
               responses={401: UNAUTHENTICATED, 404: {"description": "Conversation not found"}})
def delete_conversation(conv_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    conv = (
        db.query(AssistantConversation)
        .filter(AssistantConversation.id == conv_id, AssistantConversation.user_id == user.id)
        .first()
    )
    if conv is None:
        raise HTTPException(404, "Conversation not found")
    db.delete(conv)
    db.commit()


@router.delete("/conversations", status_code=204, summary="Delete all Setu Copilot conversations owned by the user",
               responses={401: UNAUTHENTICATED})
def delete_all_conversations(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.query(AssistantConversation).filter(AssistantConversation.user_id == user.id).all()
    for conv in rows:
        db.delete(conv)
    db.commit()


@router.post("/messages/{msg_id}/feedback", summary="Record thumbs feedback on an assistant reply",
             responses={401: UNAUTHENTICATED, 404: {"description": "Message not found"}})
def record_feedback(
    msg_id: str,
    req: FeedbackIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    msg = (
        db.query(AssistantMessage)
        .join(AssistantConversation, AssistantMessage.conversation_id == AssistantConversation.id)
        .filter(AssistantMessage.id == msg_id, AssistantConversation.user_id == user.id)
        .first()
    )
    if msg is None:
        raise HTTPException(404, "Message not found")
    msg.feedback = req.feedback
    db.add(msg)
    db.commit()
    return {"id": msg.id, "feedback": msg.feedback}


@router.post(
    "/chat",
    summary="Chat with Setu Copilot (Server-Sent Events)",
    description=(
        "Streams a verified reply over SSE (`text/event-stream`). All model tools are scoped "
        "strictly to the signed-in user's own application; every number in the answer is "
        "checked against this turn's tool outputs before streaming; offline lite mode activates "
        "automatically without a key or network."
    ),
    responses={
        200: {"content": {"text/event-stream": {}}},
        401: UNAUTHENTICATED,
        403: {"description": "Opt-in disabled"},
        429: {"description": "Per-user rate limit exceeded"},
    },
)
async def chat_stream(
    req: ChatRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    svc: ScoringService = Depends(get_service),
):
    if user.assistant_opt_in is False:
        raise HTTPException(403, "Turn on Setu Copilot opt-in to ask questions.")

    allowed, retry_after = rate_limiter.allow(f"user:{user.id}", assistant_config.rate_per_min())
    if not allowed:
        raise HTTPException(
            429,
            f"Too many assistant requests; try again in {retry_after} s.",
            headers={"Retry-After": str(retry_after)},
        )

    conv: AssistantConversation | None = None
    if req.conversation_id:
        conv = (
            db.query(AssistantConversation)
            .filter(AssistantConversation.id == req.conversation_id, AssistantConversation.user_id == user.id)
            .first()
        )
        if conv is None:
            raise HTTPException(404, "Conversation not found")

    if conv is not None:
        user_turns = sum(1 for m in conv.messages if m.role == "user")
        if user_turns >= assistant_config.max_turns():
            raise HTTPException(400, "Maximum conversation turns reached; start a new chat.")

    if conv is None:
        title = req.message.strip().splitlines()[0][:64] or "Setu Copilot"
        conv = AssistantConversation(user_id=user.id, title=title, language=req.language)
        if not config.read_only():
            db.add(conv)
            db.flush()

    history = (
        [{"role": m.role, "content": m.content} for m in conv.messages]
        if conv.id and conv.messages
        else []
    )
    user_msg = AssistantMessage(
        conversation_id=conv.id,
        role="user",
        content=req.message.strip(),
        mode="user",
        ai_generated=False,
    )
    if not config.read_only():
        db.add(user_msg)
        db.flush()

    ctx = ToolContext(db=db, user=user, svc=svc, language=req.language)
    turn = await generate_copilot_turn(message=req.message.strip(), history=history, ctx=ctx)

    assistant_msg = AssistantMessage(
        conversation_id=conv.id,
        role="assistant",
        content=turn["content"],
        cards=turn["cards"],
        sources=turn["sources"],
        actions=turn["actions"],
        suggestions=turn["suggestions"],
        mode=turn["mode"],
        ai_generated=True,
    )
    if not config.read_only():
        conv.language = ctx.language
        conv.updated_at = _now()
        db.add(conv)
        db.add(assistant_msg)
        db.commit()
        db.refresh(assistant_msg)

    async def event_stream():
        yield _sse("meta", {
            "conversation_id": conv.id,
            "message_id": assistant_msg.id,
            "mode": turn["mode"],
            "model": turn["model"],
            "language": ctx.language,
            "ai_generated": True,
            "tool_trace": turn["tool_trace"],
        })
        # Stream verified answer in smooth chunks
        text = turn["content"]
        tokens = text.split(" ")
        chunk_size = max(3, min(8, len(tokens) // 6 or 3))
        for i in range(0, len(tokens), chunk_size):
            part = " ".join(tokens[i:i + chunk_size])
            if i + chunk_size < len(tokens):
                part += " "
            yield _sse("delta", {"text": part})
            await asyncio.sleep(0)

        for card in turn["cards"]:
            yield _sse("card", card)
        for act in turn["actions"]:
            yield _sse("action", act)
        if turn["sources"]:
            yield _sse("sources", {"sources": turn["sources"]})
        if turn["suggestions"]:
            yield _sse("suggestions", {"chips": turn["suggestions"]})
        yield _sse("done", {
            "conversation_id": conv.id,
            "message_id": assistant_msg.id,
            "mode": turn["mode"],
            "model": turn["model"],
            "language": ctx.language,
            "verified": turn["verified"],
            "fallback_used": turn["fallback_used"],
            "safety_refusal": turn["safety_refusal"],
            "content": text,
            "cards": turn["cards"],
            "sources": turn["sources"],
            "actions": turn["actions"],
            "suggestions": turn["suggestions"],
        })

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get(
    "/officer/case-copilot",
    summary="Officer Case Copilot brief (AI-drafted, read-only lookup, never auto-submitted)",
    responses={401: UNAUTHENTICATED, 403: FORBIDDEN, 404: {"description": "Case not found"}},
)
async def officer_case_copilot_get(
    applicant_id: str = Query(..., min_length=1, max_length=64),
    user: User = Depends(require("officer")),
    db: Session = Depends(get_db),
):
    return await build_officer_case_copilot(applicant_id, user, db)


@router.post(
    "/officer/case-copilot",
    summary="Officer Case Copilot brief (AI-drafted, never auto-submitted)",
    responses={401: UNAUTHENTICATED, 403: FORBIDDEN, 404: {"description": "Case not found"}},
)
async def officer_case_copilot(
    req: OfficerCopilotIn,
    user: User = Depends(require("officer")),
    db: Session = Depends(get_db),
):
    return await build_officer_case_copilot(req.applicant_id, user, db)
