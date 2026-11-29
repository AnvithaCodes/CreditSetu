"""Private, optional CPU translation for English UI copy and source excerpts."""

import hashlib
import os
import re
from collections import OrderedDict
from functools import lru_cache
from importlib.util import find_spec
from pathlib import Path
from threading import BoundedSemaphore, Lock
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from src.api.deps import current_user
from src.config import PROJECT_ROOT

router = APIRouter(tags=["Local translation"])
LANGUAGES = {
    "hi": "hin_Deva", "hing": "hin_Deva", "kn": "kan_Knda",
    "mr": "mar_Deva", "ta": "tam_Taml", "te": "tel_Telu",
}
MODEL_FILES = {
    "model.bin": 619704329, "sentencepiece.bpe.model": 4852054,
    "config.json": 233, "shared_vocabulary.json": 6177383,
}
LOCK = Lock()
IN_FLIGHT = BoundedSemaphore(2)
CACHE_LOCK = Lock()
CACHE_SIZE = 1500
_cache: OrderedDict[tuple[int, str, bytes], str] = OrderedDict()
Text = Annotated[str, StringConstraints(min_length=1, max_length=1200)]


class TranslationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    language: Literal["hi", "hing", "kn", "mr", "ta", "te"]
    texts: list[Text] = Field(min_length=1, max_length=32)

    @field_validator("texts")
    @classmethod
    def validate_batch(cls, texts: list[str]) -> list[str]:
        if sum(map(len, texts)) > 6000:
            raise ValueError("Translation requires at most 6000 characters")
        return texts


def model_path() -> Path:
    configured = os.getenv("CREDITSETU_TRANSLATION_MODEL")
    return Path(configured) if configured else PROJECT_ROOT / "tools" / "translation" / "nllb"


def installed() -> bool:
    path = model_path()
    custom = os.getenv("CREDITSETU_TRANSLATION_MODEL")
    try:
        ready = all((path / file).stat().st_size == size if not custom
                    else (path / file).stat().st_size > 0 for file, size in MODEL_FILES.items())
    except OSError:
        return False
    return ready and all(
        find_spec(module) is not None for module in ("ctranslate2", "sentencepiece", "indic_transliteration")
    )


@lru_cache(maxsize=1)
def _load(path: str):
    import ctranslate2
    from sentencepiece import SentencePieceProcessor

    translator = ctranslate2.Translator(
        path, device="cpu", compute_type="int8",
        inter_threads=2, intra_threads=2, max_queued_batches=2,
    )
    tokenizer = SentencePieceProcessor(model_file=str(Path(path) / "sentencepiece.bpe.model"))
    return translator, tokenizer


def _translate(texts: list[str], source: str, target: str) -> list[str]:
    with LOCK:
        translator, tokenizer = _load(str(model_path()))
    inputs = [[source, *tokenizer.encode(text, out_type=str), "</s>"] for text in texts]
    results = translator.translate_batch(
        inputs, target_prefix=[[target] for _ in inputs], beam_size=2,
        max_input_length=640, max_decoding_length=640, max_batch_size=8,
    )
    translated = [tokenizer.decode(item.hypotheses[0][1:]).strip() for item in results]
    return translated


def translate_batch(language: str, texts: list[str]) -> list[str]:
    translated = _translate(texts, "eng_Latn", LANGUAGES[language])
    if language == "hing":
        from indic_transliteration import sanscript

        translated = [sanscript.transliterate(text, sanscript.DEVANAGARI, sanscript.ITRANS) for text in translated]
    return [result or original for original, result in zip(texts, translated, strict=True)]


def english_query(text: str, language: str) -> str:
    script = {
        "kn": "\u0c80-\u0cff", "te": "\u0c00-\u0c7f", "ta": "\u0b80-\u0bff",
        "hi": "\u0900-\u097f", "mr": "\u0900-\u097f",
    }.get(language)
    if not script or not re.search(f"[{script}]", text) or not installed():
        return text
    if not IN_FLIGHT.acquire(timeout=4):
        return text
    try:
        return _translate([text], LANGUAGES[language], "eng_Latn")[0] or text
    except (ImportError, OSError, RuntimeError, ValueError):
        return text
    finally:
        IN_FLIGHT.release()


@router.get("/translation/status")
def status():
    available = installed()
    return {"available": available, "languages": sorted(LANGUAGES) if available else []}


@router.post("/translation")
def translate(body: TranslationRequest, response: Response, user=Depends(current_user)):
    response.headers["Cache-Control"] = "no-store"
    if not installed():
        raise HTTPException(503, "Local translation model is unavailable")
    sources = dict.fromkeys(body.texts)
    keys = {source: (user.id, body.language, hashlib.sha256(source.encode()).digest()) for source in sources}
    with CACHE_LOCK:
        results = {source: _cache[key] for source, key in keys.items() if key in _cache}
        for source in results:
            _cache.move_to_end(keys[source])
    missing = [source for source in sources if source not in results]
    if missing:
        if not IN_FLIGHT.acquire(timeout=12):
            raise HTTPException(503, "Local translator is busy. Try again shortly.")
        try:
            translated = translate_batch(body.language, missing)
        except (ImportError, OSError, RuntimeError, ValueError) as exc:
            raise HTTPException(503, "Local translation engine could not complete the request") from exc
        finally:
            IN_FLIGHT.release()
        with CACHE_LOCK:
            for source, result in zip(missing, translated, strict=True):
                key = keys[source]
                _cache[key] = results[source] = result
                _cache.move_to_end(key)
            while len(_cache) > CACHE_SIZE:
                _cache.popitem(last=False)
    return {"translations": [results[source] for source in body.texts]}
