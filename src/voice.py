"""
CreditSetu -- Server-side voice: text-to-speech and speech-to-text for Indian languages

Many applicants' phones and PCs have no installed voice for Hindi, Marathi, Tamil, Telugu
or Kannada, so the browser's own speech synthesis stays silent exactly for the people who
need it most (those who cannot read comfortably). The dashboard uses a device voice when one
exists and falls back to these endpoints otherwise.

Engines, in order of preference (first configured wins):

  1. Bhashini  -- the Government of India's language platform (bhashini.gov.in): natural
                  voices AND speech recognition. Enabled by BHASHINI_USER_ID +
                  BHASHINI_API_KEY (free registration). Text and audio are sent to
                  Bhashini's servers.
  2. Gemini    -- Google's Gemini text-to-speech (natural voices for every language here;
                  it detects the language itself). Enabled by GEMINI_API_KEY, the key Setu
                  Copilot already uses; GEMINI_TTS=0 switches it off. Text is sent to Google.
                  On a quota or service error it rests for a while and eSpeak speaks instead.
  3. eSpeak NG -- offline, free, private; every language here; robotic, and rough for
                  Marathi, Tamil, Telugu and Kannada. Enabled when the espeak-ng binary is
                  found (ESPEAK_NG_PATH, PATH, or tools/espeak-ng). Text-to-speech only.

Standard library only (subprocess + urllib): no new dependency.
"""

import base64
import json
import logging
import os
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
from collections import OrderedDict
from pathlib import Path

from src import config

log = logging.getLogger(__name__)

# UI locale -> language code each engine understands. Hinglish is Hindi in Latin script:
# Bhashini's Hindi voice expects Devanagari, and eSpeak's English rules read romanised Hindi
# more intelligibly than its Hindi voice does, so Hinglish speaks with the English voice.
LANGUAGES = ("en", "hing", "hi", "mr", "ta", "te", "kn")
ESPEAK_VOICE = {"en": "en", "hing": "en", "hi": "hi", "mr": "mr", "ta": "ta", "te": "te", "kn": "kn"}
BHASHINI_LANG = {"en": "en", "hing": "hi", "hi": "hi", "mr": "mr", "ta": "ta", "te": "te", "kn": "kn"}

MAX_TEXT = 500                 # characters per request (one or two sentences)
MAX_AUDIO_BYTES = 2_000_000    # ~60 s of 16 kHz mono WAV
ESPEAK_RATE_WPM = 150          # a little slower than eSpeak's 175 default: easier to follow
TIMEOUT_S = 20


class VoiceUnavailable(RuntimeError):
    """No engine can do this (status 503 / 501 at the API)."""


class VoiceEngineError(RuntimeError):
    """The engine failed (status 502 at the API)."""


# --- eSpeak NG ----------------------------------------------------------------------------
def fix_wav_sizes(data: bytes) -> bytes:
    """eSpeak streaming to stdout cannot seek back, so its WAV header carries placeholder
    sizes (~0x7FFFFFFF: "13 hours"). Browsers then show a wrong duration and some refuse to
    play. Rewrite the RIFF and data chunk sizes to the real length."""
    at = data.find(b"data", 12)
    if not data.startswith(b"RIFF") or at < 0:
        return data
    out = bytearray(data)
    out[4:8] = (len(data) - 8).to_bytes(4, "little")
    out[at + 4:at + 8] = (len(data) - at - 8).to_bytes(4, "little")
    return bytes(out)


def find_espeak() -> tuple[str, str | None] | None:
    """(executable, data dir or None). A copy extracted without installing (tools/) needs
    --path to find its espeak-ng-data; an installed one knows its own."""
    explicit = os.getenv("ESPEAK_NG_PATH")
    candidates = [Path(explicit)] if explicit else []
    for name in ("espeak-ng", "espeak-ng.exe"):
        found = shutil.which(name)
        if found:
            candidates.append(Path(found))
    candidates.append(config.PROJECT_ROOT / "tools" / "espeak-ng" / "eSpeak NG" / "espeak-ng.exe")
    for exe in candidates:
        if exe.is_file():
            data = exe.parent / "espeak-ng-data"
            return str(exe), (str(exe.parent) if data.is_dir() else None)
    return None


class EspeakEngine:
    name = "espeak-ng"
    asr = False

    def __init__(self, exe: str, data_dir: str | None):
        self.exe, self.data_dir = exe, data_dir

    def synthesize(self, text: str, lang: str) -> bytes:
        args = [self.exe]
        if self.data_dir:
            args.append(f"--path={self.data_dir}")
        # -b 1: input is UTF-8 (read from stdin, never a shell argument -- a Windows
        # command line mangles Devanagari and Tamil into question marks).
        args += ["-v", ESPEAK_VOICE[lang], "-s", str(ESPEAK_RATE_WPM), "-b", "1", "--stdout"]
        try:
            out = subprocess.run(args, input=text.encode("utf-8"), capture_output=True, timeout=TIMEOUT_S)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise VoiceEngineError(f"espeak-ng failed: {exc}") from exc
        if out.returncode != 0 or not out.stdout.startswith(b"RIFF"):
            raise VoiceEngineError(f"espeak-ng failed: {out.stderr.decode('utf-8', 'replace')[:200]}")
        return fix_wav_sizes(out.stdout)

    def transcribe(self, audio: bytes, lang: str) -> str:
        raise VoiceUnavailable("eSpeak NG has no speech recognition")


# --- Bhashini (ULCA pipeline API) -----------------------------------------------------------
class BhashiniEngine:
    """Two-step Bhashini pipeline: getModelsPipeline (per task + language) returns a
    serviceId and an inference endpoint + key; the compute call does the work. The config
    answer is cached per (task, language)."""
    name = "bhashini"
    asr = True

    def __init__(self, user_id: str, api_key: str,
                 pipeline_id: str = "64392f96daac500b55c543cd",
                 config_url: str = "https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline"):
        self.user_id, self.api_key = user_id, api_key
        self.pipeline_id, self.config_url = pipeline_id, config_url
        self._configs: dict[tuple[str, str], dict] = {}
        self._lock = threading.Lock()

    @staticmethod
    def _post(url: str, body: dict, headers: dict) -> dict:
        request = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"),
                                         headers={"Content-Type": "application/json", **headers})
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
                return json.loads(response.read().decode("utf-8"))
        except Exception as exc:                       # noqa: BLE001 - network, HTTP, JSON
            raise VoiceEngineError(f"Bhashini request failed: {exc}") from exc

    def _config(self, task: str, lang: str) -> dict:
        key = (task, lang)
        with self._lock:
            if key in self._configs:
                return self._configs[key]
        answer = self._post(
            self.config_url,
            {"pipelineTasks": [{"taskType": task, "config": {"language": {"sourceLanguage": lang}}}],
             "pipelineRequestConfig": {"pipelineId": self.pipeline_id}},
            {"userID": self.user_id, "ulcaApiKey": self.api_key})
        try:
            service = answer["pipelineResponseConfig"][0]["config"][0]
            endpoint = answer["pipelineInferenceAPIEndPoint"]
            resolved = {"serviceId": service["serviceId"], "url": endpoint["callbackUrl"],
                        "auth": {endpoint["inferenceApiKey"]["name"]: endpoint["inferenceApiKey"]["value"]}}
        except (KeyError, IndexError, TypeError) as exc:
            raise VoiceEngineError(f"Bhashini has no {task} model for '{lang}'") from exc
        with self._lock:
            self._configs[key] = resolved
        return resolved

    def synthesize(self, text: str, lang: str) -> bytes:
        code = BHASHINI_LANG[lang]
        cfg = self._config("tts", code)
        answer = self._post(cfg["url"], {
            "pipelineTasks": [{"taskType": "tts", "config": {
                "language": {"sourceLanguage": code}, "serviceId": cfg["serviceId"],
                "gender": "female", "samplingRate": 22050}}],
            "inputData": {"input": [{"source": text}]},
        }, cfg["auth"])
        try:
            audio = base64.b64decode(answer["pipelineResponse"][0]["audio"][0]["audioContent"])
        except (KeyError, IndexError, TypeError, ValueError) as exc:
            raise VoiceEngineError("Bhashini returned no audio") from exc
        return audio

    def transcribe(self, audio: bytes, lang: str) -> str:
        code = BHASHINI_LANG[lang]
        cfg = self._config("asr", code)
        answer = self._post(cfg["url"], {
            "pipelineTasks": [{"taskType": "asr", "config": {
                "language": {"sourceLanguage": code}, "serviceId": cfg["serviceId"],
                "audioFormat": "wav", "samplingRate": 16000}}],
            "inputData": {"audio": [{"audioContent": base64.b64encode(audio).decode("ascii")}]},
        }, cfg["auth"])
        try:
            return str(answer["pipelineResponse"][0]["output"][0]["source"]).strip()
        except (KeyError, IndexError, TypeError) as exc:
            raise VoiceEngineError("Bhashini returned no transcript") from exc


# --- Gemini text-to-speech (Interactions API) -----------------------------------------------
GEMINI_TTS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts"
GEMINI_TTS_VOICE = "Kore"
# Delivery direction, sent apart from the text (it is never read aloud). Applicants may be
# hearing financial terms for the first time: unhurried and plain beats lively.
GEMINI_TTS_STYLE = "calm, clear and unhurried, like a helpful bank officer explaining to a customer"
GEMINI_PCM_RATE = 24000        # the model's audio: 24 kHz, mono, 16-bit signed little-endian PCM

# After a failure Gemini rests, so every later sentence does not wait for the same error before
# eSpeak takes over. A quota answer (429) honours Retry-After; a refusal (bad key, model not
# offered to this project) rests longer because it will not fix itself in a minute.
_gemini_rest_until = 0.0
_gemini_lock = threading.Lock()


def _gemini_rest(seconds: float, reason: str):
    global _gemini_rest_until
    with _gemini_lock:
        _gemini_rest_until = max(_gemini_rest_until, time.monotonic() + seconds)
    log.warning("Gemini TTS unavailable for %ds (%s); eSpeak NG speaks instead", seconds, reason)


def _gemini_resting() -> bool:
    with _gemini_lock:
        return time.monotonic() < _gemini_rest_until


def pcm_to_wav(pcm: bytes, rate: int = GEMINI_PCM_RATE) -> bytes:
    """Wrap headerless 16-bit mono PCM in a WAV header so a browser <audio> can play it."""
    header = (b"RIFF" + (36 + len(pcm)).to_bytes(4, "little") + b"WAVEfmt "
              + (16).to_bytes(4, "little") + (1).to_bytes(2, "little") + (1).to_bytes(2, "little")
              + rate.to_bytes(4, "little") + (rate * 2).to_bytes(4, "little")
              + (2).to_bytes(2, "little") + (16).to_bytes(2, "little")
              + b"data" + len(pcm).to_bytes(4, "little"))
    return header + pcm


def _rate_from_mime(mime: str) -> int:
    for part in mime.replace(" ", "").split(";"):
        if part.lower().startswith("rate="):
            try:
                return int(part[5:])
            except ValueError:
                break
    return GEMINI_PCM_RATE


def _gemini_audio(answer: dict) -> tuple[bytes, str] | None:
    """(audio bytes, mime type) from an Interactions answer; also accepts the older
    generateContent shape (candidates -> parts -> inlineData)."""
    found = None
    for step in answer.get("steps") or []:
        if isinstance(step, dict) and step.get("type") == "model_output":
            for item in step.get("content") or []:
                if isinstance(item, dict) and item.get("type") == "audio" and item.get("data"):
                    found = (item["data"], str(item.get("mime_type") or item.get("mimeType") or ""))
    if found is None:
        for candidate in answer.get("candidates") or []:
            for part in ((candidate or {}).get("content") or {}).get("parts") or []:
                inline = (part or {}).get("inlineData") or (part or {}).get("inline_data")
                if inline and inline.get("data"):
                    found = (inline["data"], str(inline.get("mimeType") or inline.get("mime_type") or ""))
    if found is None:
        return None
    return base64.b64decode(found[0]), found[1]


class GeminiEngine:
    name = "gemini"
    asr = False

    def __init__(self, api_key: str, model: str = GEMINI_TTS_MODEL, voice: str = GEMINI_TTS_VOICE,
                 style: str = GEMINI_TTS_STYLE, url: str = GEMINI_TTS_URL):
        self.api_key, self.model, self.voice, self.style, self.url = api_key, model, voice, style, url

    def synthesize(self, text: str, lang: str) -> bytes:
        if _gemini_resting():
            raise VoiceEngineError("Gemini TTS is resting after an error")
        content = {"type": "text", "text": text}
        if self.style:
            content["annotations"] = [{"type": "speech_metadata", "style": self.style}]
        body = {"model": self.model,
                "input": [{"type": "user_input", "content": [content]}],
                "response_format": {"type": "audio"},
                "generation_config": {"speech_config": [{"voice": self.voice}]}}
        request = urllib.request.Request(
            self.url, data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": self.api_key})
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
                answer = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code == 429 or exc.code >= 500:
                retry = str(exc.headers.get("Retry-After", "")) if exc.headers is not None else ""
                _gemini_rest(min(int(retry), 600) if retry.isdigit() else 60, f"HTTP {exc.code}")
            elif exc.code in (401, 403, 404):
                _gemini_rest(600, f"HTTP {exc.code}")
            # Any other 4xx concerns this one text (e.g. a blocked sentence): eSpeak speaks it,
            # and the next sentence tries Gemini again.
            raise VoiceEngineError(f"Gemini TTS answered HTTP {exc.code}") from exc
        except Exception as exc:                       # noqa: BLE001 - network, timeout, JSON
            _gemini_rest(30, type(exc).__name__)
            raise VoiceEngineError(f"Gemini TTS request failed: {exc}") from exc
        audio = _gemini_audio(answer) if isinstance(answer, dict) else None
        if not audio or not audio[0]:
            raise VoiceEngineError("Gemini TTS returned no audio")
        data, mime = audio
        if data.startswith(b"RIFF"):
            return fix_wav_sizes(data)
        return pcm_to_wav(data, _rate_from_mime(mime))   # audio/l16 (headerless PCM)

    def transcribe(self, audio: bytes, lang: str) -> str:
        raise VoiceUnavailable("Gemini TTS has no speech recognition here")


# --- selection + cache -----------------------------------------------------------------------
_cache: "OrderedDict[tuple[str, str, str], bytes]" = OrderedDict()
_cache_lock = threading.Lock()
CACHE_ENTRIES = 256
CACHE_BYTES = 24_000_000       # ~8 minutes of Gemini audio: bounded on a 512 MB instance


def engines() -> list:
    """Configured engines, best first. Read at call time (tests and operators can change env)."""
    found = []
    user, key = os.getenv("BHASHINI_USER_ID"), os.getenv("BHASHINI_API_KEY")
    if user and key:
        found.append(BhashiniEngine(user, key,
                                    os.getenv("BHASHINI_PIPELINE_ID", "64392f96daac500b55c543cd"),
                                    os.getenv("BHASHINI_CONFIG_URL",
                                              "https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline")))
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    if gemini_key and os.getenv("GEMINI_TTS", "1").strip() != "0":
        found.append(GeminiEngine(gemini_key,
                                  os.getenv("GEMINI_TTS_MODEL", "").strip() or GEMINI_TTS_MODEL,
                                  os.getenv("GEMINI_TTS_VOICE", "").strip() or GEMINI_TTS_VOICE,
                                  os.getenv("GEMINI_TTS_STYLE", GEMINI_TTS_STYLE).strip()))
    espeak = find_espeak()
    if espeak:
        found.append(EspeakEngine(*espeak))
    return found


def capabilities() -> dict:
    available = engines()
    tts = available[0] if available else None
    asr = next((e for e in available if e.asr), None)
    return {
        "tts": {"engine": tts.name if tts else None, "languages": list(LANGUAGES) if tts else []},
        "asr": {"engine": asr.name if asr else None, "languages": list(LANGUAGES) if asr else []},
    }


def synthesize(text: str, lang: str) -> tuple[bytes, str]:
    """(WAV bytes, engine name). The first engine that succeeds wins; results are cached."""
    available = engines()
    if not available:
        raise VoiceUnavailable("No speech engine is configured on this server")
    errors = []
    for engine in available:
        key = (engine.name, lang, text)
        with _cache_lock:
            if key in _cache:
                _cache.move_to_end(key)
                return _cache[key], engine.name
        try:
            audio = engine.synthesize(text, lang)
        except VoiceEngineError as exc:
            errors.append(str(exc))
            continue                                   # e.g. Bhashini down -> eSpeak
        with _cache_lock:
            _cache[key] = audio
            while len(_cache) > CACHE_ENTRIES or (
                    len(_cache) > 1 and sum(len(v) for v in _cache.values()) > CACHE_BYTES):
                _cache.popitem(last=False)
        return audio, engine.name
    raise VoiceEngineError("; ".join(errors))


def transcribe(audio: bytes, lang: str) -> tuple[str, str]:
    engine = next((e for e in engines() if e.asr), None)
    if engine is None:
        raise VoiceUnavailable("Server speech recognition needs Bhashini (BHASHINI_USER_ID + BHASHINI_API_KEY)")
    return engine.transcribe(audio, lang), engine.name


def clear_cache():
    global _gemini_rest_until
    with _cache_lock:
        _cache.clear()
    with _gemini_lock:
        _gemini_rest_until = 0.0
