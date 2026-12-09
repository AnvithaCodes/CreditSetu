"""Server-side voice for applicants whose device has no voice for their language."""

from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from src import voice

router = APIRouter(tags=["voice"])

Lang = Literal["en", "hing", "hi", "mr", "ta", "te", "kn"]


class TtsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(..., min_length=1, max_length=voice.MAX_TEXT,
                      description=f"One or two sentences (at most {voice.MAX_TEXT} characters)")
    lang: Lang = Field(..., description="UI language of the text")


class EngineInfo(BaseModel):
    engine: str | None = Field(None, description="bhashini, gemini, espeak-ng, or null when unavailable")
    languages: list[str]


class VoiceCapabilities(BaseModel):
    tts: EngineInfo
    asr: EngineInfo


class Transcript(BaseModel):
    text: str
    engine: str


@router.get("/voice/capabilities", response_model=VoiceCapabilities,
            summary="Which server voice engines are available",
            description="The dashboard speaks with a device voice when the device has one for the "
                        "language, and otherwise with the server engine named here. Bhashini (when "
                        "BHASHINI_USER_ID / BHASHINI_API_KEY are set) gives natural voices and speech "
                        "recognition; Gemini (when GEMINI_API_KEY is set) gives natural voices; "
                        "eSpeak NG (offline) is the fallback. The last two are text-to-speech only.")
def voice_capabilities():
    return voice.capabilities()


@router.post("/voice/tts", summary="Speak a sentence (WAV)",
             response_class=Response,
             responses={200: {"content": {"audio/wav": {}}, "description": "WAV audio"},
                        502: {"description": "The engine failed"},
                        503: {"description": "No speech engine configured"}},
             description="Synthesises one or two sentences of UI text in the given language and "
                         "returns WAV audio. With Bhashini or Gemini configured the text is sent to "
                         "that service; with eSpeak NG it never leaves the server. The X-Voice-Engine "
                         "header names the engine that spoke. Responses are cached.")
def voice_tts(req: TtsRequest):
    try:
        audio, engine = voice.synthesize(req.text.strip(), req.lang)
    except voice.VoiceUnavailable as exc:
        raise HTTPException(503, str(exc))
    except voice.VoiceEngineError as exc:
        raise HTTPException(502, str(exc))
    # Signed-in API responses are never stored by a cache (Cache-Control: no-store, set in
    # src/api/security_headers.py); voice.synthesize keeps its own server-side cache.
    return Response(audio, media_type="audio/wav", headers={"X-Voice-Engine": engine})


@router.post("/voice/asr", response_model=Transcript, summary="Transcribe speech",
             responses={413: {"description": "Audio too long"},
                        415: {"description": "Not a WAV file"},
                        501: {"description": "No server speech recognition (needs Bhashini)"},
                        502: {"description": "The engine failed"}},
             description="Request body: a 16 kHz mono WAV recording (the dashboard converts its "
                         "microphone recording before sending). Used only when the browser has no "
                         "speech recognition of its own. Needs Bhashini; the audio is sent to Bhashini.")
async def voice_asr(request: Request, lang: Lang = Query(..., description="Spoken language")):
    audio = await request.body()
    if len(audio) > voice.MAX_AUDIO_BYTES:
        raise HTTPException(413, "Recording too long; keep it under about a minute")
    if not audio.startswith(b"RIFF"):
        raise HTTPException(415, "Send a WAV recording")
    try:
        text, engine = voice.transcribe(audio, lang)
    except voice.VoiceUnavailable as exc:
        raise HTTPException(501, str(exc))
    except voice.VoiceEngineError as exc:
        raise HTTPException(502, str(exc))
    return {"text": text, "engine": engine}
