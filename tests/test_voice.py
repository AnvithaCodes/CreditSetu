"""Server voice: eSpeak NG text-to-speech, the Bhashini adapter, engine choice, and the API."""

import base64
import io
import json
import wave

import pytest

from src import voice

HAVE_ESPEAK = voice.find_espeak() is not None
needs_espeak = pytest.mark.skipif(not HAVE_ESPEAK, reason="espeak-ng not installed (see README: Voice)")


def _wav_seconds(data: bytes) -> float:
    with wave.open(io.BytesIO(data)) as w:
        return w.getnframes() / w.getframerate()


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    for name in ("BHASHINI_USER_ID", "BHASHINI_API_KEY", "BHASHINI_PIPELINE_ID", "BHASHINI_CONFIG_URL"):
        monkeypatch.delenv(name, raising=False)
    voice.clear_cache()
    yield
    voice.clear_cache()


@pytest.fixture()
def no_espeak(monkeypatch):
    monkeypatch.setattr(voice, "find_espeak", lambda: None)


class FakeBhashini:
    """Stands in for urllib.request.urlopen: a config answer, then compute answers."""

    def __init__(self, transcript="कारण खोलो"):
        self.calls = []
        self.transcript = transcript

    def __call__(self, request, timeout=None):
        body = json.loads(request.data.decode("utf-8"))
        self.calls.append((request.full_url, dict(request.header_items()), body))
        if "pipelineRequestConfig" in body:
            task = body["pipelineTasks"][0]["taskType"]
            answer = {"pipelineResponseConfig": [{"config": [{"serviceId": f"svc-{task}"}]}],
                      "pipelineInferenceAPIEndPoint": {"callbackUrl": "https://compute.example/run",
                                                       "inferenceApiKey": {"name": "Authorization",
                                                                           "value": "inference-key"}}}
        elif body["pipelineTasks"][0]["taskType"] == "tts":
            answer = {"pipelineResponse": [{"audio": [{"audioContent": base64.b64encode(b"RIFF-bhashini").decode()}]}]}
        else:
            answer = {"pipelineResponse": [{"output": [{"source": f" {self.transcript} "}]}]}
        return _Response(json.dumps(answer).encode("utf-8"))


class _Response(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


# --- eSpeak NG: real synthesis ---------------------------------------------------------------
@needs_espeak
@pytest.mark.parametrize("lang,text", [
    ("en", "Your range sits above the approval line."),
    ("hing", "Aapki range approval line se upar hai."),
    ("hi", "यह दायरा स्वीकृति रेखा से ऊपर है।"),
    ("mr", "ही श्रेणी मंजुरी रेषेच्या वर आहे."),
    ("ta", "இந்த வரம்பு ஒப்புதல் கோட்டுக்கு மேல் உள்ளது."),
    ("te", "ఈ పరిధి ఆమోద రేఖ పైన ఉంది."),
    ("kn", "ಈ ವ್ಯಾಪ್ತಿ ಅನುಮೋದನೆ ರೇಖೆಯ ಮೇಲಿದೆ."),
])
def test_espeak_speaks_every_ui_language(lang, text):
    audio, engine = voice.synthesize(text, lang)
    assert engine == "espeak-ng"
    assert audio.startswith(b"RIFF")
    assert _wav_seconds(audio) > 0.8                        # real speech, not a silent stub


@needs_espeak
def test_native_script_reaches_espeak_intact():
    # Text goes over stdin as UTF-8: a Windows command line would turn Devanagari into "?",
    # making every Hindi sentence the same few "question mark" sounds.
    one, _ = voice.synthesize("आपका दायरा थोड़ा ऊपर जाएगा।", "hi")
    two, _ = voice.synthesize("इस आवेदन के लिए अभी कोई कदम उपलब्ध नहीं हैं।", "hi")
    assert one != two
    assert abs(_wav_seconds(one) - _wav_seconds(two)) > 0.3


@needs_espeak
def test_synthesis_is_cached(monkeypatch):
    voice.synthesize("Cached sentence.", "en")
    monkeypatch.setattr(voice.EspeakEngine, "synthesize",
                        lambda *a: (_ for _ in ()).throw(AssertionError("engine called again")))
    audio, _ = voice.synthesize("Cached sentence.", "en")
    assert audio.startswith(b"RIFF")


def test_espeak_failure_is_an_engine_error(tmp_path):
    engine = voice.EspeakEngine(str(tmp_path / "missing-espeak.exe"), None)
    with pytest.raises(voice.VoiceEngineError):
        engine.synthesize("hello", "en")


def test_find_espeak_honours_the_env_override(monkeypatch, tmp_path):
    exe = tmp_path / "espeak-ng.exe"
    exe.write_bytes(b"")
    (tmp_path / "espeak-ng-data").mkdir()
    monkeypatch.setenv("ESPEAK_NG_PATH", str(exe))
    assert voice.find_espeak() == (str(exe), str(tmp_path))


# --- engine choice ----------------------------------------------------------------------------
def test_no_engine_means_no_capabilities(no_espeak):
    caps = voice.capabilities()
    assert caps == {"tts": {"engine": None, "languages": []}, "asr": {"engine": None, "languages": []}}
    with pytest.raises(voice.VoiceUnavailable):
        voice.synthesize("hello", "en")
    with pytest.raises(voice.VoiceUnavailable):
        voice.transcribe(b"RIFF", "hi")


def test_bhashini_is_preferred_when_configured(monkeypatch, no_espeak):
    monkeypatch.setenv("BHASHINI_USER_ID", "user")
    monkeypatch.setenv("BHASHINI_API_KEY", "key")
    caps = voice.capabilities()
    assert caps["tts"]["engine"] == "bhashini" and caps["asr"]["engine"] == "bhashini"
    assert set(caps["tts"]["languages"]) == set(voice.LANGUAGES)


def test_espeak_alone_offers_tts_but_not_asr(monkeypatch):
    monkeypatch.setattr(voice, "find_espeak", lambda: ("espeak-ng", None))
    caps = voice.capabilities()
    assert caps["tts"]["engine"] == "espeak-ng"
    assert caps["asr"] == {"engine": None, "languages": []}


def test_falls_back_to_espeak_when_bhashini_fails(monkeypatch):
    monkeypatch.setenv("BHASHINI_USER_ID", "user")
    monkeypatch.setenv("BHASHINI_API_KEY", "key")
    monkeypatch.setattr(voice, "find_espeak", lambda: ("espeak-ng", None))
    monkeypatch.setattr(voice.urllib.request, "urlopen",
                        lambda *a, **k: (_ for _ in ()).throw(OSError("bhashini down")))
    monkeypatch.setattr(voice.EspeakEngine, "synthesize", lambda self, text, lang: b"RIFF-espeak")
    assert voice.synthesize("नमस्ते", "hi") == (b"RIFF-espeak", "espeak-ng")


# --- Bhashini adapter (mocked network) ------------------------------------------------------
def test_bhashini_tts_request_and_response(monkeypatch):
    fake = FakeBhashini()
    monkeypatch.setattr(voice.urllib.request, "urlopen", fake)
    engine = voice.BhashiniEngine("user", "key", pipeline_id="pipe", config_url="https://config.example")
    assert engine.synthesize("नमस्ते", "hing") == b"RIFF-bhashini"
    config_url, config_headers, config_body = fake.calls[0]
    assert config_url == "https://config.example"
    assert config_headers["Userid"] == "user" and config_headers["Ulcaapikey"] == "key"
    assert config_body["pipelineRequestConfig"] == {"pipelineId": "pipe"}
    assert config_body["pipelineTasks"][0]["config"]["language"]["sourceLanguage"] == "hi"   # Hinglish -> hi
    url, headers, body = fake.calls[1]
    assert url == "https://compute.example/run" and headers["Authorization"] == "inference-key"
    assert body["pipelineTasks"][0]["config"]["serviceId"] == "svc-tts"
    assert body["inputData"]["input"] == [{"source": "नमस्ते"}]
    engine.synthesize("दूसरा", "hi")
    assert len(fake.calls) == 3                               # the config answer is cached


def test_bhashini_asr_request_and_response(monkeypatch):
    fake = FakeBhashini(transcript="காரணம் திற")
    monkeypatch.setattr(voice.urllib.request, "urlopen", fake)
    engine = voice.BhashiniEngine("user", "key")
    assert engine.transcribe(b"RIFF....", "ta") == "காரணம் திற"
    body = fake.calls[1][2]
    assert body["pipelineTasks"][0]["config"]["audioFormat"] == "wav"
    assert base64.b64decode(body["inputData"]["audio"][0]["audioContent"]) == b"RIFF...."


def test_bhashini_without_a_model_is_an_engine_error(monkeypatch):
    monkeypatch.setattr(voice.urllib.request, "urlopen", lambda *a, **k: _Response(b'{"pipelineResponseConfig": []}'))
    with pytest.raises(voice.VoiceEngineError, match="no tts model"):
        voice.BhashiniEngine("user", "key").synthesize("hello", "en")


# --- API ----------------------------------------------------------------------------------------
def test_api_capabilities(client, monkeypatch):
    monkeypatch.setattr(voice, "find_espeak", lambda: ("espeak-ng", None))
    r = client.get("/api/voice/capabilities")
    assert r.status_code == 200
    assert r.json()["tts"]["engine"] == "espeak-ng"
    assert r.json()["asr"]["engine"] is None


def test_api_tts_returns_wav(client, monkeypatch):
    monkeypatch.setattr(voice, "find_espeak", lambda: ("espeak-ng", None))
    monkeypatch.setattr(voice.EspeakEngine, "synthesize", lambda self, text, lang: b"RIFF" + text.encode())
    r = client.post("/api/voice/tts", json={"text": "  नमस्ते  ", "lang": "hi"})
    assert r.status_code == 200
    assert r.headers["content-type"] == "audio/wav"
    assert r.headers["x-voice-engine"] == "espeak-ng"
    assert r.content == "RIFFनमस्ते".encode()                # trimmed before synthesis


@needs_espeak
def test_api_tts_end_to_end_with_espeak(client):
    r = client.post("/api/voice/tts", json={"text": "ಈ ವ್ಯಾಪ್ತಿ ಅನುಮೋದನೆ ರೇಖೆಯ ಮೇಲಿದೆ.", "lang": "kn"})
    assert r.status_code == 200 and _wav_seconds(r.content) > 0.8


@pytest.mark.parametrize("body", [
    {"text": "", "lang": "hi"},
    {"text": "x" * (voice.MAX_TEXT + 1), "lang": "hi"},
    {"text": "hello", "lang": "fr"},
    {"text": "hello", "lang": "hi", "voice": "male"},
])
def test_api_tts_validation(client, body):
    assert client.post("/api/voice/tts", json=body).status_code == 422


def test_api_tts_without_engine_is_503(client, no_espeak):
    assert client.post("/api/voice/tts", json={"text": "hello", "lang": "en"}).status_code == 503


def test_api_tts_engine_failure_is_502(client, monkeypatch):
    monkeypatch.setattr(voice, "find_espeak", lambda: ("espeak-ng", None))
    monkeypatch.setattr(voice.EspeakEngine, "synthesize",
                        lambda *a: (_ for _ in ()).throw(voice.VoiceEngineError("boom")))
    assert client.post("/api/voice/tts", json={"text": "hello", "lang": "en"}).status_code == 502


def test_api_asr_needs_bhashini(client, monkeypatch):
    monkeypatch.setattr(voice, "find_espeak", lambda: ("espeak-ng", None))
    r = client.post("/api/voice/asr?lang=hi", content=b"RIFF" + b"\0" * 64,
                    headers={"Content-Type": "audio/wav"})
    assert r.status_code == 501


def test_api_asr_with_bhashini(client, monkeypatch, no_espeak):
    monkeypatch.setenv("BHASHINI_USER_ID", "user")
    monkeypatch.setenv("BHASHINI_API_KEY", "key")
    monkeypatch.setattr(voice.urllib.request, "urlopen", FakeBhashini())
    r = client.post("/api/voice/asr?lang=hi", content=b"RIFF" + b"\0" * 64,
                    headers={"Content-Type": "audio/wav"})
    assert r.status_code == 200
    assert r.json() == {"text": "कारण खोलो", "engine": "bhashini"}


def test_api_asr_rejects_non_wav_and_oversize(client):
    assert client.post("/api/voice/asr?lang=hi", content=b"OggS....").status_code == 415
    big = b"RIFF" + b"\0" * voice.MAX_AUDIO_BYTES
    assert client.post("/api/voice/asr?lang=hi", content=big).status_code == 413
    assert client.post("/api/voice/asr?lang=xx", content=b"RIFF").status_code == 422


def test_voice_endpoints_are_documented(client):
    paths = client.get("/openapi.json").json()["paths"]
    for path in ("/api/voice/capabilities", "/api/voice/tts", "/api/voice/asr"):
        assert path in paths
    assert "audio/wav" in paths["/api/voice/tts"]["post"]["responses"]["200"]["content"]


def test_streaming_wav_header_sizes_are_rewritten():
    pcm = b"\x01\x00" * 100
    streamed = b"RIFF" + (0x7FFFF024).to_bytes(4, "little") + b"WAVEfmt " + (16).to_bytes(4, "little") \
        + (1).to_bytes(2, "little") + (1).to_bytes(2, "little") + (22050).to_bytes(4, "little") \
        + (44100).to_bytes(4, "little") + (2).to_bytes(2, "little") + (16).to_bytes(2, "little") \
        + b"data" + (0x7FFFF000).to_bytes(4, "little") + pcm
    fixed = voice.fix_wav_sizes(streamed)
    assert _wav_seconds(fixed) == pytest.approx(100 / 22050)
    assert int.from_bytes(fixed[4:8], "little") == len(fixed) - 8
    assert voice.fix_wav_sizes(b"not a wav") == b"not a wav"
