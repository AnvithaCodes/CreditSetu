import { useEffect, useRef, useState, type FormEvent } from "react";
import { Mic, MicOff, Send } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui";
import { SPEECH_LANG, type LangCode } from "../../i18n";
import type { VoiceCommand } from "../../lib/voiceCommands";
import { isNativeApp } from "../../lib/platform";
import { NativeRecognition } from "../../lib/nativeSpeech";

// The parser and the server-voice helpers load on first use (a typed or spoken command),
// not with the page.
const loadParser = () => import("../../lib/voiceCommands");
const loadVoiceServer = () => import("../../lib/voiceServer");

/** Longest server-recognised command: a few words, never a recording left running. */
const MAX_RECORDING_MS = 7000;

interface SpeechRecognitionResultLike {
  readonly length: number;
  [index: number]: { transcript: string };
}

interface SpeechRecognitionEventLike {
  readonly results: { readonly length: number; [index: number]: SpeechRecognitionResultLike };
}

interface SpeechRecognitionErrorLike {
  error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
}

type RecognitionCtor = new () => SpeechRecognitionLike;

/** Browser SpeechRecognition (in the Android app, the native recogniser), or null when the API
 *  is unavailable. */
export function getRecognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  if (isNativeApp()) return NativeRecognition as unknown as RecognitionCtor;
  const candidate = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition ?? null;
}

export interface VoiceCommandsProps {
  /**
   * Run a parsed command. Return a short confirmation string to show under the
   * box; return nothing to fall back to the generic "Heard: …" message.
   */
  onCommand: (command: VoiceCommand) => string | void | Promise<string | void>;
  className?: string;
}

/**
 * Voice command box for the applicant home.
 *
 * Speech goes through the browser's SpeechRecognition when it exists (Chrome, Edge; it
 * understands hi-IN, ta-IN, te-IN, kn-IN, mr-IN). Otherwise the mic records a short clip and
 * the CreditSetu server transcribes it (Bhashini, when configured). When neither is
 * available the mic says so plainly. The hint buttons and the typed box always work, and
 * every path feeds the same deterministic parser, which understands each language's script.
 */
export function VoiceCommands({ onCommand, className }: VoiceCommandsProps) {
  const { t, i18n } = useTranslation();
  const [listening, setListening] = useState(false);
  const [draft, setDraft] = useState("");
  const [feedback, setFeedback] = useState("");
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stopTimer = useRef<number | undefined>(undefined);

  const lang = (i18n.language as LangCode) ?? "en";

  useEffect(
    () => () => {
      recognition.current?.abort();
      recognition.current = null;
      window.clearTimeout(stopTimer.current);
      if (recorder.current?.state === "recording") recorder.current.stop();
      recorder.current = null;
    },
    [],
  );

  function run(text: string, fromSpeech = false) {
    const clean = text.trim();
    if (!clean) return;
    void (async () => {
      const command = (await loadParser()).parseCommand(clean);
      const result = await onCommand(command);
      if (command.kind === "unknown") {
        setFeedback(fromSpeech ? `${t("voice.heard", { text: clean })} ${t("voice.unknown")}` : t("voice.unknown"));
      } else {
        setFeedback(result ?? (fromSpeech ? t("voice.heard", { text: clean }) : ""));
      }
      setDraft("");
    })();
  }

  function stop() {
    recognition.current?.stop();
    window.clearTimeout(stopTimer.current);
    if (recorder.current?.state === "recording") recorder.current.stop();
    setListening(false);
  }

  /** Browser recognition. Resolves false when it could not even start. */
  function listenInBrowser(Ctor: RecognitionCtor): boolean {
    const recognizer = new Ctor();
    recognizer.lang = lang === "en" ? "en-US" : (SPEECH_LANG[lang] ?? "en-IN");
    recognizer.interimResults = false;
    recognizer.maxAlternatives = 1;
    recognizer.continuous = false;
    recognizer.onresult = (event) => {
      setListening(false);
      run(event.results?.[0]?.[0]?.transcript ?? "", true);
    };
    recognizer.onerror = (event) => {
      setListening(false);
      const error = event.error ?? "";
      if (isNativeApp() && (error === "not-allowed" || error === "no-speech")) {
        setFeedback(error === "not-allowed" ? t("voice.micBlocked") : t("voice.micFailed"));
      } else if (error === "not-allowed" || error === "service-not-allowed") {
        // Speech service blocked (often a privacy setting): the server path may still work.
        void listenOnServer(t("voice.micBlocked"));
      } else if (error === "language-not-supported" || error === "network") {
        void listenOnServer(t("voice.micUnavailable"));
      } else if (error !== "aborted") {
        setFeedback(t("voice.micFailed"));
      }
    };
    recognizer.onend = () => setListening(false);
    recognition.current = recognizer;
    try {
      recognizer.start();
      return true;
    } catch {
      return false;
    }
  }

  /** Record a short clip and let the server transcribe it; `otherwise` explains a dead end. */
  async function listenOnServer(otherwise: string) {
    const canRecord =
      typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
    const voice = await loadVoiceServer();
    if (!canRecord || !(await voice.serverCanTranscribe(lang))) {
      setFeedback(otherwise);
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setFeedback(t("voice.micBlocked"));
      return;
    }
    const chunks: Blob[] = [];
    const media = new MediaRecorder(stream);
    recorder.current = media;
    media.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    media.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      setListening(false);
      if (!chunks.length) return;
      setFeedback(t("voice.understanding"));
      void (async () => {
        try {
          const wav = await voice.toWav16k(new Blob(chunks, { type: media.mimeType }));
          const text = await voice.transcribe(wav, lang);
          if (text.trim()) run(text, true);
          else setFeedback(t("voice.micFailed"));
        } catch {
          setFeedback(t("voice.micFailed"));
        }
      })();
    };
    media.start();
    setListening(true);
    setFeedback(t("voice.listening"));
    stopTimer.current = window.setTimeout(() => {
      if (media.state === "recording") media.stop();
    }, MAX_RECORDING_MS);
  }

  function listen() {
    if (listening) {
      stop();
      return;
    }
    setFeedback("");
    const Ctor = getRecognitionCtor();
    if (Ctor && listenInBrowser(Ctor)) {
      setListening(true);
      setFeedback(t("voice.listening"));
      return;
    }
    void listenOnServer(t("voice.micUnavailable"));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run(draft);
  }

  const hints = [t("voice.hintOpenWhy"), t("voice.hintOpenImprove"), t("voice.hintRead")];

  return (
    <section
      className={`cs-voice ${className ?? ""}`.trim()}
      aria-label={t("voice.commands")}
    >
      <div className="cs-voice__head">
        <h2 className="cs-voice__title">
          <Mic aria-hidden="true" focusable="false" size={18} />
          {t("voice.commands")}
        </h2>
        <Button
          variant={listening ? "primary" : "secondary"}
          size="sm"
          onClick={listen}
          aria-pressed={listening}
        >
          {listening ? (
            <MicOff aria-hidden="true" focusable="false" size={16} />
          ) : (
            <Mic aria-hidden="true" focusable="false" size={16} />
          )}
          {listening ? t("voice.stop") : t("voice.speakCommand")}
        </Button>
      </div>

      <form className="cs-voice__form" onSubmit={submit}>
        <input
          className="cs-input"
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t("voice.commandPlaceholder")}
          aria-label={t("voice.commands")}
          autoComplete="off"
        />
        <Button type="submit" size="sm" variant="secondary" aria-label={t("voice.commands")}>
          <Send aria-hidden="true" focusable="false" size={16} />
        </Button>
      </form>

      <div className="cs-voice__hints">
        {hints.map((hint) => (
          <button key={hint} type="button" className="cs-voice__hint" onClick={() => run(hint)}>
            {hint}
          </button>
        ))}
      </div>

      {feedback ? (
        <p className="cs-voice__feedback" role="status">
          {feedback}
        </p>
      ) : null}
    </section>
  );
}
