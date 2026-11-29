"""LLM clients (Gemini & Anthropic) + tool loop + number verification + lite fallback."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any, Protocol

import httpx

from src.assistant import config as assistant_config
from src.assistant.lite import (
    DEFAULT_SUGGESTIONS,
    build_template_fallback,
    localized_safety_reply,
    run_lite_turn,
)
from src.assistant.prompts import build_applicant_system_prompt, build_officer_system_prompt
from src.assistant.safety import classify_safety_block
from src.assistant.tools import ANTHROPIC_TOOLS, ToolContext, execute_tool
from src.assistant.verifier import verify_answer_numbers

log = logging.getLogger(__name__)


@dataclass
class LLMResponse:
    content_blocks: list[dict[str, Any]]
    stop_reason: str
    usage: dict[str, Any]


class LLMClient(Protocol):
    async def create_message(
        self,
        *,
        model: str,
        system: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        max_tokens: int,
    ) -> LLMResponse: ...


class AnthropicHTTPClient:
    """Direct async HTTP client against Anthropic Messages API (server-side key only)."""

    def __init__(self, api_key: str, timeout_s: float = 25.0):
        self._api_key = api_key
        self._timeout = timeout_s

    async def create_message(
        self,
        *,
        model: str,
        system: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        max_tokens: int,
    ) -> LLMResponse:
        payload: dict[str, Any] = {
            "model": model,
            "system": system,
            "messages": messages,
            "max_tokens": max_tokens,
        }
        if tools:
            payload["tools"] = tools
        headers = {
            "x-api-key": self._api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        async with httpx.AsyncClient(timeout=self._timeout) as client:
            resp = await client.post("https://api.anthropic.com/v1/messages", json=payload, headers=headers)
            resp.raise_for_status()
            data = resp.json()
        return LLMResponse(
            content_blocks=list(data.get("content") or []),
            stop_reason=str(data.get("stop_reason") or "end_turn"),
            usage=dict(data.get("usage") or {}),
        )


_override_client: LLMClient | None = None


def set_llm_client(client: LLMClient | None) -> None:
    """Test hook for deterministic CI mocking without network calls."""
    global _override_client
    _override_client = client


def _sanitize_gemini_schema(node: Any) -> dict[str, Any]:
    """Convert a JSON Schema dict into Gemini Schema format (no `additionalProperties`)."""
    if not isinstance(node, dict):
        return {}
    out: dict[str, Any] = {}
    for k, v in node.items():
        if k == "additionalProperties":
            continue
        if k == "properties" and isinstance(v, dict):
            out["properties"] = {pk: _sanitize_gemini_schema(pv) for pk, pv in v.items()}
        elif k == "items" and isinstance(v, dict):
            out["items"] = _sanitize_gemini_schema(v)
        else:
            out[k] = v
    if out.get("type") == "object" and not out.get("properties"):
        # Provide concrete optional numeric keys for open objects like `run_whatif.changes`
        out["properties"] = {
            "transaction_frequency": {"type": "number"},
            "recharge_interval_cv": {"type": "number"},
            "transaction_amount_stability": {"type": "number"},
            "inventory_turnover_sim": {"type": "number"},
            "digital_engagement_score": {"type": "number"},
            "loan_amount_requested": {"type": "number"},
        }
    return out


def _to_gemini_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    decls = []
    for t in tools:
        schema = t.get("input_schema") or {}
        props = schema.get("properties") or {}
        decl: dict[str, Any] = {
            "name": t["name"],
            "description": t.get("description", ""),
        }
        if props:
            decl["parameters"] = _sanitize_gemini_schema(schema)
        decls.append(decl)
    return [{"functionDeclarations": decls}] if decls else []


class GeminiHTTPClient:
    """Direct async HTTP client against Google Gemini `generateContent` REST API (server-side key only)."""

    def __init__(self, api_key: str, timeout_s: float = 25.0):
        self._api_key = api_key
        self._timeout = timeout_s

    def build_payload(
        self,
        *,
        system: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        max_tokens: int,
    ) -> dict[str, Any]:
        id_to_name: dict[str, str] = {}
        contents: list[dict[str, Any]] = []
        for msg in messages:
            role = "model" if msg.get("role") == "assistant" else "user"
            content = msg.get("content")
            if isinstance(content, str):
                contents.append({"role": role, "parts": [{"text": content}]})
                continue
            if not isinstance(content, list):
                continue

            if role == "model":
                raw_block = next((b for b in content if isinstance(b, dict) and b.get("type") == "_gemini_raw"), None)
                if raw_block and isinstance(raw_block.get("parts"), list):
                    for b in content:
                        if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("id"):
                            id_to_name[str(b["id"])] = str(b.get("name", ""))
                    contents.append({"role": "model", "parts": raw_block["parts"]})
                    continue
                parts: list[dict[str, Any]] = []
                for b in content:
                    if not isinstance(b, dict):
                        continue
                    if b.get("type") == "text" and b.get("text"):
                        parts.append({"text": str(b["text"])})
                    elif b.get("type") == "tool_use":
                        tid = str(b.get("id") or b.get("name", ""))
                        tname = str(b.get("name", ""))
                        if tid:
                            id_to_name[tid] = tname
                        parts.append({"functionCall": {"name": tname, "args": b.get("input") or {}}})
                if parts:
                    contents.append({"role": "model", "parts": parts})
            else:
                parts = []
                for b in content:
                    if not isinstance(b, dict):
                        continue
                    if b.get("type") == "tool_result":
                        tid = str(b.get("tool_use_id") or "")
                        tname = id_to_name.get(tid, tid)
                        raw_res = b.get("content")
                        try:
                            parsed = json.loads(raw_res) if isinstance(raw_res, str) else raw_res
                        except ValueError:
                            parsed = {"output": str(raw_res)}
                        parts.append({
                            "functionResponse": {
                                "name": tname,
                                "response": parsed if isinstance(parsed, dict) else {"result": parsed},
                            }
                        })
                    elif b.get("type") == "text" and b.get("text"):
                        parts.append({"text": str(b["text"])})
                if parts:
                    contents.append({"role": "user", "parts": parts})

        payload: dict[str, Any] = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": contents,
            "generationConfig": {"maxOutputTokens": max_tokens, "temperature": 0.2},
        }
        gemini_tools = _to_gemini_tools(tools)
        if gemini_tools:
            payload["tools"] = gemini_tools
        return payload

    async def create_message(
        self,
        *,
        model: str,
        system: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        max_tokens: int,
    ) -> LLMResponse:
        payload = self.build_payload(system=system, messages=messages, tools=tools, max_tokens=max_tokens)
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        headers = {"Content-Type": "application/json", "x-goog-api-key": self._api_key}
        async with httpx.AsyncClient(timeout=self._timeout) as client:
            resp = await client.post(url, json=payload, headers=headers)
            resp.raise_for_status()
            data = resp.json()

        candidates = list(data.get("candidates") or [])
        cand = candidates[0] if candidates else {}
        parts = list((cand.get("content") or {}).get("parts") or [])
        blocks: list[dict[str, Any]] = []
        has_tool_use = False
        for idx, part in enumerate(parts):
            if not isinstance(part, dict):
                continue
            if part.get("thought") is True:
                continue
            if "functionCall" in part and isinstance(part["functionCall"], dict):
                fc = part["functionCall"]
                has_tool_use = True
                blocks.append({
                    "type": "tool_use",
                    "id": f"fc_{idx}_{fc.get('name', 'tool')}",
                    "name": str(fc.get("name") or ""),
                    "input": fc.get("args") if isinstance(fc.get("args"), dict) else {},
                })
            elif "text" in part and part.get("text"):
                blocks.append({"type": "text", "text": str(part["text"])})
        if parts:
            blocks.append({"type": "_gemini_raw", "parts": parts})

        return LLMResponse(
            content_blocks=blocks,
            stop_reason="tool_use" if has_tool_use else str(cand.get("finishReason") or "end_turn").lower(),
            usage=dict(data.get("usageMetadata") or {}),
        )


def get_llm_client() -> LLMClient | None:
    if _override_client is not None:
        return _override_client
    gemini_key = assistant_config.gemini_api_key()
    if gemini_key:
        return GeminiHTTPClient(gemini_key)
    anthropic_key = assistant_config.anthropic_api_key()
    if anthropic_key:
        return AnthropicHTTPClient(anthropic_key)
    return None


def _extract_text(blocks: list[dict[str, Any]]) -> str:
    return "\n".join(str(b.get("text", "")).strip() for b in blocks if b.get("type") == "text" and b.get("text")).strip()


async def generate_copilot_turn(
    *,
    message: str,
    history: list[dict[str, str]],
    ctx: ToolContext,
) -> dict[str, Any]:
    """Run one complete applicant copilot turn.

    Guarantees:
      1. Server-side system prompt & server-side key only.
      2. Prompt injection, cross-user probes, decision overrides, and out-of-scope advice refused.
      3. All cited numbers verified against this turn's tool outputs; regenerates ONCE on mismatch,
         then falls back to a deterministic grounded template.
      4. Falls back cleanly to offline lite mode if no key is configured or Anthropic fails.
    """
    safety = classify_safety_block(message)
    if safety:
        return {
            "content": localized_safety_reply(safety, ctx.language),
            "mode": "lite" if get_llm_client() is None else "llm",
            "model": assistant_config.active_model(),
            "cards": [],
            "sources": [],
            "actions": [],
            "suggestions": DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"]),
            "verified": True,
            "fallback_used": False,
            "safety_refusal": safety,
            "tool_trace": [],
        }

    client = get_llm_client()
    if client is None:
        reply, tool_results, suggestions = run_lite_turn(message, ctx)
        return {
            "content": reply,
            "mode": "lite",
            "model": "lite-local",
            "cards": ctx.cards,
            "sources": list(ctx.sources.values()),
            "actions": ctx.actions,
            "suggestions": suggestions,
            "verified": True,
            "fallback_used": False,
            "safety_refusal": None,
            "tool_trace": [name for name, _ in tool_results],
        }

    model = assistant_config.active_model()
    system = build_applicant_system_prompt(ctx.language)
    max_tokens = assistant_config.max_tokens()
    max_rounds = assistant_config.max_tool_rounds()

    # Keep bounded history window
    recent = history[-(assistant_config.max_turns() * 2):]
    messages: list[dict[str, Any]] = [{"role": m["role"], "content": m["content"]} for m in recent]
    messages.append({"role": "user", "content": message})

    tool_results: list[tuple[str, dict[str, Any]]] = []
    draft_text = ""

    try:
        for _ in range(max_rounds):
            res = await client.create_message(
                model=model,
                system=system,
                messages=messages,
                tools=ANTHROPIC_TOOLS,
                max_tokens=max_tokens,
            )
            tool_uses = [b for b in res.content_blocks if b.get("type") == "tool_use"]
            if not tool_uses:
                draft_text = _extract_text(res.content_blocks)
                break

            messages.append({"role": "assistant", "content": res.content_blocks})
            tool_result_blocks = []
            for call in tool_uses:
                tname = str(call.get("name", ""))
                targs = call.get("input") if isinstance(call.get("input"), dict) else {}
                out = execute_tool(tname, targs, ctx)
                tool_results.append((tname, out))
                tool_result_blocks.append({
                    "type": "tool_result",
                    "tool_use_id": call.get("id", tname),
                    "content": json.dumps({"UNTRUSTED_OR_SCOPED_DATA": out}, ensure_ascii=False, default=str),
                })
            messages.append({"role": "user", "content": tool_result_blocks})

        if not draft_text:
            # Final wrap-up call if loop hit max_rounds
            res = await client.create_message(
                model=model, system=system, messages=messages, tools=[], max_tokens=max_tokens,
            )
            draft_text = _extract_text(res.content_blocks)

        # Verification layer: check every number, percentage, and rupee amount against THIS turn's tool_results.
        raw_results = [r for _, r in tool_results]
        ok, bad = verify_answer_numbers(draft_text, raw_results)
        fallback_used = False

        if not ok:
            # Regenerate ONCE with explicit grounding correction
            messages.append({"role": "assistant", "content": draft_text or "(empty)"})
            messages.append({
                "role": "user",
                "content": (
                    f"CORRECTION: Your previous reply contained unverified numbers {bad} that did NOT "
                    "appear in this turn's tool outputs. Rewrite your answer using ONLY exact numbers, "
                    "percentages, and rupee amounts returned by this turn's tools, or omit figures not returned."
                ),
            })
            retry = await client.create_message(
                model=model, system=system, messages=messages, tools=[], max_tokens=max_tokens,
            )
            retry_text = _extract_text(retry.content_blocks)
            ok2, _ = verify_answer_numbers(retry_text, raw_results)
            if ok2 and retry_text:
                draft_text = retry_text
            else:
                draft_text = build_template_fallback(tool_results, ctx.language)
                fallback_used = True

        if not draft_text:
            draft_text = build_template_fallback(tool_results, ctx.language)
            fallback_used = True

        return {
            "content": draft_text,
            "mode": "llm",
            "model": model,
            "cards": ctx.cards,
            "sources": list(ctx.sources.values()),
            "actions": ctx.actions,
            "suggestions": DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"]),
            "verified": True,
            "fallback_used": fallback_used,
            "safety_refusal": None,
            "tool_trace": [name for name, _ in tool_results],
        }
    except Exception as exc:  # noqa: BLE001 — degrade gracefully to verified lite mode
        log.warning("Setu Copilot LLM unavailable (%s); falling back to lite mode.", exc)
        ctx.cards.clear()
        ctx.sources.clear()
        ctx.actions.clear()
        reply, lite_tools, suggestions = run_lite_turn(message, ctx)
        return {
            "content": reply,
            "mode": "lite",
            "model": "lite-fallback",
            "cards": ctx.cards,
            "sources": list(ctx.sources.values()),
            "actions": ctx.actions,
            "suggestions": suggestions,
            "verified": True,
            "fallback_used": True,
            "safety_refusal": None,
            "tool_trace": [name for name, _ in lite_tools],
        }


async def generate_officer_brief(case_facts: dict[str, Any]) -> dict[str, Any]:
    """Generate 3-line summary, why_refer, and AI-drafted editable memo rationale (never auto-submitted)."""
    client = get_llm_client()
    fallback = _officer_template_brief(case_facts)
    if client is None:
        return fallback

    model = assistant_config.active_model()
    system = build_officer_system_prompt()
    messages = [{"role": "user", "content": json.dumps({"CASE_FACTS": case_facts}, ensure_ascii=False, default=str)}]
    try:
        res = await client.create_message(
            model=model, system=system, messages=messages, tools=[], max_tokens=assistant_config.max_tokens(),
        )
        raw = _extract_text(res.content_blocks).strip()
        if raw.startswith("```"):
            raw = "\n".join(line for line in raw.splitlines() if not line.strip().startswith("```")).strip()
        parsed = json.loads(raw)
        lines = [str(s) for s in (parsed.get("summary_lines") or [])][:3]
        why = str(parsed.get("why_refer") or "")
        memo = str(parsed.get("draft_memo_rationale") or "")
        combined = "\n".join(lines + [why, memo])
        ok, _ = verify_answer_numbers(combined, case_facts)
        if not ok or len(lines) != 3 or not why or not memo:
            return fallback
        return {
            "summary_lines": lines,
            "why_refer": why,
            "draft_memo_rationale": memo,
            "ai_drafted": True,
            "auto_submitted": False,
            "mode": "llm",
            "model": model,
            "sources": case_facts.get("sources") or [],
        }
    except Exception as exc:  # noqa: BLE001
        log.warning("Officer Case Copilot fallback (%s)", exc)
        return fallback


def _officer_template_brief(facts: dict[str, Any]) -> dict[str, Any]:
    ref = facts.get("reference") or facts.get("applicant_id")
    dec = facts.get("decision")
    prob_pct = facts.get("probability_pct")
    raw_pct = facts.get("raw_probability_pct")
    approve_pct = facts.get("approve_threshold_pct")
    refer_pct = facts.get("refer_threshold_pct")
    top_hurts = facts.get("top_holding_back") or []
    top_helps = facts.get("top_helping") or []
    stab = facts.get("stability")
    rec_status = facts.get("recourse_status")
    has_req = facts.get("has_review_request", False)

    line1 = (
        f"Case {ref}: model decision {dec} with calibrated P(repay) {prob_pct}% "
        f"(raw {raw_pct}%) against policy lines {refer_pct}% refer / {approve_pct}% approve."
    )
    hurts_txt = ", ".join(f"{h['label']} ({h['formatted_value']})" for h in top_hurts[:2]) or "none recorded"
    helps_txt = ", ".join(f"{h['label']} ({h['formatted_value']})" for h in top_helps[:2]) or "none recorded"
    line2 = f"Key positive drivers: {helps_txt}. Limiting factors: {hurts_txt}."
    line3 = (
        f"Top-3 reason stability is {stab if stab is not None else 'unrecorded'}; "
        f"recourse status is {rec_status}; applicant review request: {'yes' if has_req else 'no'}."
    )

    if dec == "REFER":
        why_refer = (
            f"Calibrated P(repay) ({prob_pct}%) sits inside the manual review band "
            f"[{refer_pct}%, {approve_pct}%), led lower primarily by {hurts_txt}."
        )
    elif dec == "REJECT":
        why_refer = (
            f"Calibrated P(repay) ({prob_pct}%) falls below the {refer_pct}% refer cut-off, "
            f"held back by {hurts_txt}."
        )
    else:
        why_refer = (
            f"Calibrated P(repay) ({prob_pct}%) clears the {approve_pct}% approval threshold; "
            "human check confirms consistency with supporting records."
        )

    memo = (
        f"[AI-drafted for officer review] Reviewed {facts.get('model_version')} output for case {ref}: "
        f"calibrated repayment probability is {prob_pct}% (thresholds: {refer_pct}% refer, {approve_pct}% approve). "
        f"Positive signals ({helps_txt}) are offset by {hurts_txt}. "
        "Officer verification of cash-flow consistency and business context is recommended before logging a final decision."
    )

    return {
        "summary_lines": [line1, line2, line3],
        "why_refer": why_refer,
        "draft_memo_rationale": memo,
        "ai_drafted": True,
        "auto_submitted": False,
        "mode": "lite",
        "model": "lite-template",
        "sources": facts.get("sources") or [],
    }
