/**
 * Text-to-speech. The UI only talks to TTSAdapter, which answers one question per locale --
 * can this be spoken, and how? -- and speaks sentence by sentence for the read-along.
 *
 * HybridTTS (the default) prefers an installed device voice (natural, offline, instant) and
 * falls back to the server voice (src/lib/voiceServer.ts: eSpeak NG offline or Bhashini) when
 * the device has none. Many phones and PCs ship no Hindi, Marathi, Tamil, Telugu or Kannada
 * voice, so without the fallback the people who most need to hear the page hear nothing.
 */
import { VOICE_PREFIX, type LangCode } from "../i18n";
import { MAX_TTS_CHARS, serverCanSpeak, synthesize } from "./voiceServer";
import { isNativeApp } from "./platform";

/** How a locale is spoken: an installed device voice, or audio from the CreditSetu server. */
export type SpeechRoute = "device" | "server";

export interface TTSAdapter {
  /** Human name for diagnostics, e.g. "hybrid". */
  readonly name: string;
  /** How `locale` would be spoken right now, or null when nothing can speak it. */
  routeFor(locale: LangCode): Promise<SpeechRoute | null>;
  /**
   * Speak sentences one at a time, calling `onSentence` with the index being spoken (-1 when
   * finished) -- this powers the read-along highlight. Resolves when done or cancelled.
   */
  speakSentences(sentences: string[], locale: LangCode, onSentence?: (index: number) => void): Promise<void>;
  cancel(): void;
}

/** The browser's own speechSynthesis, addressed by BCP-47 tag. */
export interface DeviceSpeech {
  supported(): boolean;
  /** True when at least one installed voice matches the language prefix. */
  hasVoiceFor(langPrefix: string): boolean;
  /** Resolves once the (asynchronously populated) voice list is available. */
  voicesReady(): Promise<void>;
  speak(text: string, lang: string): Promise<void>;
  speakSentences(sentences: string[], lang: string, onSentence?: (index: number) => void): Promise<void>;
  cancel(): void;
}

export class WebSpeechTTS implements DeviceSpeech {
  readonly name = "web-speech";

  /** Increments on cancel; a stale sentence loop notices and stops. */
  private generation = 0;
  /** Resolves the in-flight utterance when cancel() interrupts it. */
  private pending: (() => void) | null = null;

  supported(): boolean {
    return typeof window !== "undefined" && "speechSynthesis" in window;
  }

  hasVoiceFor(langPrefix: string): boolean {
    if (!this.supported()) return false;
    const prefix = langPrefix.toLowerCase();
    return window.speechSynthesis
      .getVoices()
      .some((voice) => voice.lang.toLowerCase().startsWith(prefix));
  }

  voicesReady(): Promise<void> {
    if (!this.supported()) return Promise.resolve();
    const synth = window.speechSynthesis;
    if (synth.getVoices().length > 0) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        synth.removeEventListener("voiceschanged", finish);
        resolve();
      };
      synth.addEventListener("voiceschanged", finish);
      // Some browsers never fire the event; do not block the UI forever.
      window.setTimeout(finish, 1200);
    });
  }

  speak(text: string, lang: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.supported()) return reject(new Error("speechSynthesis not supported"));
      const synth = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      // Prefer an installed voice for the language when one exists.
      const voice = synth
        .getVoices()
        .find((candidate) => candidate.lang.toLowerCase().startsWith(lang.split("-")[0].toLowerCase()));
      if (voice) utterance.voice = voice;

      let cancel: () => void = () => {};
      const done = () => {
        if (this.pending === cancel) this.pending = null;
      };
      cancel = () => {
        done();
        resolve();
      };
      this.pending = cancel;      utterance.onend = () => {
        done();
        resolve();
      };
      utterance.onerror = (event) => {
        done();
        reject(new Error(event.error || "speech error"));
      };
      synth.speak(utterance);
    });
  }

  async speakSentences(
    sentences: string[],
    lang: string,
    onSentence?: (index: number) => void,
  ): Promise<void> {
    const generation = ++this.generation;
    for (let index = 0; index < sentences.length; index += 1) {
      if (generation !== this.generation) return;
      onSentence?.(index);
      try {
        await this.speak(sentences[index], lang);
      } catch (error) {
        if (generation !== this.generation) return;
        throw error;
      }
      if (generation !== this.generation) return;
    }
    onSentence?.(-1);
  }

  cancel(): void {
    this.generation += 1;
    if (this.supported()) window.speechSynthesis.cancel();
    this.pending?.();
    this.pending = null;
  }
}

/**
 * Native Android TTS (@capacitor-community/text-to-speech). The Android WebView has no
 * speechSynthesis, so the APK speaks through the phone's installed TTS engine instead.
 */
export class NativeSpeechTTS implements DeviceSpeech {
  readonly name = "native-android-tts";

  private languages: string[] | null = null;
  private generation = 0;

  supported(): boolean {
    return isNativeApp();
  }

  /** The plugin module (a Capacitor plugin proxy must never resolve a promise: it throws on .then). */
  private plugin() {
    return import("@capacitor-community/text-to-speech");
  }

  async voicesReady(): Promise<void> {
    if (this.languages) return;
    try {
      const result = await (await this.plugin()).TextToSpeech.getSupportedLanguages();
      this.languages = result.languages.map((lang) => lang.toLowerCase().replace("_", "-"));
    } catch {
      this.languages = [];
    }
  }

  hasVoiceFor(langPrefix: string): boolean {
    const prefix = langPrefix.toLowerCase();
    return (this.languages ?? []).some((lang) => lang.split("-")[0] === prefix);
  }

  async speak(text: string, lang: string): Promise<void> {
    await (await this.plugin()).TextToSpeech.speak({ text, lang, rate: 1.0, pitch: 1.0, volume: 1.0, category: "playback" });
  }

  async speakSentences(sentences: string[], lang: string, onSentence?: (index: number) => void): Promise<void> {
    const generation = ++this.generation;
    for (let index = 0; index < sentences.length; index += 1) {
      if (generation !== this.generation) return;
      onSentence?.(index);
      await this.speak(sentences[index], lang);
    }
    if (generation === this.generation) onSentence?.(-1);
  }

  cancel(): void {
    this.generation += 1;
    void this.plugin().then((mod) => mod.TextToSpeech.stop()).catch(() => undefined);
  }
}

/** Split anything longer than the server's per-request limit at word boundaries. */
export function chunkForServer(sentences: string[], limit = MAX_TTS_CHARS): string[] {
  return sentences.flatMap((sentence) => {
    if (sentence.length <= limit) return [sentence];
    const parts: string[] = [];
    let rest = sentence;
    while (rest.length > limit) {
      const cut = rest.lastIndexOf(" ", limit);
      const at = cut > limit / 2 ? cut : limit;
      parts.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) parts.push(rest);
    return parts;
  });
}

const BCP47: Record<LangCode, string> = {
  en: "en-IN", hing: "hi-IN", hi: "hi-IN", ta: "ta-IN", te: "te-IN", kn: "kn-IN", mr: "mr-IN",
};

export class HybridTTS implements TTSAdapter {
  readonly name = "hybrid";
  private generation = 0;
  private audio: HTMLAudioElement | null = null;
  private stopAudio: (() => void) | null = null;

  constructor(
    private readonly device: DeviceSpeech =
      isNativeApp()
        ? new NativeSpeechTTS()
        : new WebSpeechTTS()
  ) {}

  private async deviceCan(locale: LangCode): Promise<boolean> {
    if (!this.device.supported()) return false;
    await this.device.voicesReady();
    return this.device.hasVoiceFor(VOICE_PREFIX[locale] ?? "en");
  }

  async routeFor(locale: LangCode): Promise<SpeechRoute | null> {
    if (await this.deviceCan(locale)) return "device";
    if (await serverCanSpeak(locale)) return "server";
    return null;
  }

  async speakSentences(
    sentences: string[],
    locale: LangCode,
    onSentence?: (index: number) => void,
  ): Promise<void> {
    this.cancel();
    const generation = ++this.generation;
    const route = await this.routeFor(locale);
    if (generation !== this.generation) return;
    if (route === null) throw new Error(`no voice for ${locale}`);

    let from = 0;
    if (route === "device") {
      try {
        await this.device.speakSentences(sentences, BCP47[locale] ?? "en-IN", (index) => {
          if (index >= 0) from = index;
          onSentence?.(index);
        });
        return;
      } catch (error) {
        // A device voice that fails mid-way (e.g. "synthesis-failed") hands the rest of the
        // card to the server voice instead of going silent.
        if (generation !== this.generation) return;
        if (!(await serverCanSpeak(locale))) throw error;
      }
    }
    await this.speakFromServer(sentences, from, locale, generation, onSentence);
  }

  private async speakFromServer(
    sentences: string[],
    from: number,
    locale: LangCode,
    generation: number,
    onSentence?: (index: number) => void,
  ): Promise<void> {
    // Each read-along sentence maps to one or more server chunks.
    const plan = sentences.flatMap((sentence, index) =>
      index < from ? [] : chunkForServer([sentence]).map((text) => ({ index, text })),
    );
    // Prefetch one ahead so the next sentence is ready when this one ends.
    const fetches = new Map<number, Promise<Blob>>();
    const fetchAt = (i: number) => {
      if (i < plan.length && !fetches.has(i)) fetches.set(i, synthesize(plan[i].text, locale));
      return fetches.get(i);
    };
    for (let i = 0; i < plan.length; i += 1) {
      if (generation !== this.generation) return;
      const audio = fetchAt(i)!;
      fetchAt(i + 1);
      if (i === 0 || plan[i - 1].index !== plan[i].index) onSentence?.(plan[i].index);
      const blob = await audio;
      if (generation !== this.generation) return;
      await this.play(blob);
    }
    if (generation === this.generation) onSentence?.(-1);
  }

  private play(blob: Blob): Promise<void> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      this.audio = audio;
      const finish = (error?: Error) => {
        URL.revokeObjectURL(url);
        if (this.audio === audio) this.audio = null;
        if (this.stopAudio === stop) this.stopAudio = null;
        if (error) reject(error);
        else resolve();
      };
      const stop = () => finish();
      this.stopAudio = stop;
      audio.onended = () => finish();
      audio.onerror = () => finish(new Error("audio playback failed"));
      audio.play().catch((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))));
    });
  }

  cancel(): void {
    this.generation += 1;
    this.device.cancel();
    this.audio?.pause();
    this.stopAudio?.();
    this.audio = null;
    this.stopAudio = null;
  }
}

let instance: TTSAdapter = new HybridTTS();

/** The active adapter — replace this (or inject another) to swap providers. */
export function getTTS(): TTSAdapter {
  return instance;
}

export function setTTS(adapter: TTSAdapter): void {
  instance.cancel();
  instance = adapter;
}
