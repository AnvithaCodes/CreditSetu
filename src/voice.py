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
  2. eSpeak NG -- offline, free, private; every language here; robotic but clear. Enabled
                  when the espeak-ng binary is found (ESPEAK_NG_PATH, PATH, or
                  tools/espeak-ng). Text-to-speech only.

Standard library only (subprocess + urllib): no new dependency.
"""

import base64
import json
import os
import shutil
import subprocess
import threading
import urllib.request
from collections import OrderedDict
from pathlib import Path

from src import config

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


# --- selection + cache -----------------------------------------------------------------------
_cache: "OrderedDict[tuple[str, str, str], bytes]" = OrderedDict()
_cache_lock = threading.Lock()
CACHE_ENTRIES = 256


def engines() -> list:
    """Configured engines, best first. Read at call time (tests and operators can change env)."""
    found = []
    user, key = os.getenv("BHASHINI_USER_ID"), os.getenv("BHASHINI_API_KEY")
    if user and key:
        found.append(BhashiniEngine(user, key,
                                    os.getenv("BHASHINI_PIPELINE_ID", "64392f96daac500b55c543cd"),
                                    os.getenv("BHASHINI_CONFIG_URL",
                                              "https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline")))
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
            while len(_cache) > CACHE_ENTRIES:
                _cache.popitem(last=False)
        return audio, engine.name
    raise VoiceEngineError("; ".join(errors))


def transcribe(audio: bytes, lang: str) -> tuple[str, str]:
    engine = next((e for e in engines() if e.asr), None)
    if engine is None:
        raise VoiceUnavailable("Server speech recognition needs Bhashini (BHASHINI_USER_ID + BHASHINI_API_KEY)")
    return engine.transcribe(audio, lang), engine.name


def clear_cache():
    with _cache_lock:
        _cache.clear()
