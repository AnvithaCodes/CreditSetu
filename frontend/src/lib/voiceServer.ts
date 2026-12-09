/**
 * Client for the server voice endpoints (src/api/routes/voice.py).
 *
 * Many phones and PCs have no installed Hindi, Marathi, Tamil, Telugu or Kannada voice, so
 * the browser's speechSynthesis stays silent for exactly the people who most need to hear
 * the page. The server speaks those languages (eSpeak NG offline, or Bhashini when an
 * operator configures it) and can transcribe speech when Bhashini is on.
 */
import { apiCredentials, apiUrl, authHeaders } from "./apiUrl";
import { ensureFreshSession } from "../api";
import type { LangCode } from "../i18n";

export interface VoiceCapabilities {
  tts: { engine: string | null; languages: string[] };
  asr: { engine: string | null; languages: string[] };
}

const NONE: VoiceCapabilities = {
  tts: { engine: null, languages: [] },
  asr: { engine: null, languages: [] },
};

/** The API's per-request text limit (voice.MAX_TEXT). */
export const MAX_TTS_CHARS = 500;

let capabilities: Promise<VoiceCapabilities> | null = null;

/** What the server can do. A failed probe is not cached, so the next attempt re-asks. */
export function voiceCapabilities(): Promise<VoiceCapabilities> {
  if (!capabilities) {
    const probe = ensureFreshSession()
      .then(() => fetch(apiUrl("/api/voice/capabilities"), { credentials: apiCredentials(), headers: authHeaders() }))
      .then(async (res) => (res.ok ? ((await res.json()) as VoiceCapabilities) : null))
      .catch(() => null);
    capabilities = probe.then((value) => {
      if (!value) capabilities = null;
      return value ?? NONE;
    });
  }
  return capabilities;
}

export async function serverCanSpeak(locale: LangCode): Promise<boolean> {
  return (await voiceCapabilities()).tts.languages.includes(locale);
}

export async function serverCanTranscribe(locale: LangCode): Promise<boolean> {
  return (await voiceCapabilities()).asr.languages.includes(locale);
}

/** Small LRU of synthesised sentences: replaying a card does not hit the server again. */
const audioCache = new Map<string, Promise<Blob>>();
const AUDIO_CACHE_ENTRIES = 64;

/** WAV audio for one short text in `locale`. Rejects when the server cannot speak it. */
export function synthesize(text: string, locale: LangCode, signal?: AbortSignal): Promise<Blob> {
  const clipped = text.slice(0, MAX_TTS_CHARS);
  const key = `${locale}\u0000${clipped}`;
  const hit = audioCache.get(key);
  if (hit) {
    audioCache.delete(key);
    audioCache.set(key, hit);
    return hit;
  }
  const pending = ensureFreshSession().then(() => fetch(apiUrl("/api/voice/tts"), {
    method: "POST",
    credentials: apiCredentials(),
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ text: clipped, lang: locale }),
    signal,
  })).then(async (res) => {
    if (!res.ok) throw new Error(`voice server answered ${res.status}`);
    return res.blob();
  });
  pending.catch(() => audioCache.delete(key));
  audioCache.set(key, pending);
  while (audioCache.size > AUDIO_CACHE_ENTRIES) {
    const oldest = audioCache.keys().next().value as string;
    audioCache.delete(oldest);
  }
  return pending;
}

/** Server speech-to-text (Bhashini). `wav` must be 16 kHz mono 16-bit PCM. */
export async function transcribe(wav: Blob, locale: LangCode): Promise<string> {
  await ensureFreshSession();
  const res = await fetch(
    apiUrl(`/api/voice/asr?lang=${encodeURIComponent(locale)}`),
    {
      method: "POST",
      credentials: apiCredentials(),
      headers: { "Content-Type": "audio/wav", ...authHeaders() },
      body: wav,
    }
  );

  if (!res.ok) throw new Error(`voice server answered ${res.status}`);

  const body = (await res.json()) as { text: string };
  return body.text ?? "";
}

/** 16-bit PCM mono WAV from float samples in [-1, 1]. */
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/** Decode any recorded clip (webm/ogg/mp4) and resample it to 16 kHz mono WAV for ASR. */
export async function toWav16k(recording: Blob): Promise<Blob> {
  const RATE = 16000;
  const Ctx =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) throw new Error("AudioContext not supported");
  const context = new Ctx();
  try {
    const decoded = await context.decodeAudioData(await recording.arrayBuffer());
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * RATE)), RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return encodeWav(rendered.getChannelData(0), RATE);
  } finally {
    void context.close();
  }
}
