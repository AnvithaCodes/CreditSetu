import { useEffect, useRef, useState } from "react";
import { Volume2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui";
import { LANGUAGES, languageTag, type LangCode } from "../../i18n";
import { splitSentences } from "../../lib/speech";

/** The speech engine loads on the first Listen, not with the page (it is not needed to paint). */
const loadTTS = () => import("../../lib/tts").then((mod) => mod.getTTS());

export interface CardListenProps {
  /** Unique id for the read-along region. */
  id: string;
  /** Card summary; split into sentences for the read-along highlight. */
  text: string;
  className?: string;
}

/**
 * Listen control for every applicant card.
 *
 * The component only knows the `TTSAdapter` interface: the default adapter uses an
 * installed device voice when there is one and the CreditSetu server voice otherwise
 * (eSpeak NG offline, or Bhashini). While speaking, the card shows a read-along strip and
 * highlights the sentence being spoken. If nothing can speak the language, the control
 * says so instead of silently doing nothing.
 */
export function CardListen({ id, text, className }: CardListenProps) {
  const { t, i18n } = useTranslation();
  const [speaking, setSpeaking] = useState(false);
  const [active, setActive] = useState(-1);
  const [message, setMessage] = useState("");
  const mounted = useRef(true);
  const playback = useRef(0);
  const ownsSpeech = useRef(false);

  const sentences = splitSentences(text);
  const lang = (i18n.language as LangCode) ?? "en";
  const native = LANGUAGES.find((entry) => entry.code === lang)?.native ?? "English";

  useEffect(() => {
    mounted.current = true;
    setSpeaking(false);
    setActive(-1);
    setMessage("");
    return () => {
      mounted.current = false;
      playback.current++;
      if (ownsSpeech.current) {
        void loadTTS().then((tts) => tts.cancel());
        ownsSpeech.current = false;
      }
    };
  }, [lang]);

  async function toggle() {
    const tts = await loadTTS();
    if (speaking) {
      playback.current++;
      ownsSpeech.current = false;
      tts.cancel();
      setSpeaking(false);
      setActive(-1);
      return;
    }

    setMessage("");
    setSpeaking(true);
    setActive(-1);
    const attempt = ++playback.current;
    const current = () => mounted.current && playback.current === attempt;
    const route = await tts.routeFor(lang).catch(() => null);
    if (!current()) return;
    if (route === null) {
      setSpeaking(false);
      setMessage(t("voice.noVoice", { lang: native }));
      return;
    }
    // The server voice needs a moment to synthesise; say so instead of looking frozen.
    if (route === "server") setMessage(t("voice.preparing"));
    ownsSpeech.current = true;
    try {
      await tts.speakSentences(sentences, lang, (index) => {
        if (!current()) return;
        setActive(index);
        if (index >= 0 && route === "server") setMessage(t("voice.serverVoice"));
      });
      if (current() && route === "server") setMessage("");
    } catch {
      if (current()) setMessage(t("voice.noVoice", { lang: native }));
    } finally {
      if (current()) {
        ownsSpeech.current = false;
        setSpeaking(false);
        setActive(-1);
      }
    }
  }

  const label = speaking ? t("voice.stop") : t("voice.speak");

  return (
    <div className={`cs-cardlisten ${className ?? ""}`.trim()}>
      <Button
        variant="secondary"
        size="sm"
        className="cs-listen"
        onClick={() => void toggle()}
        aria-pressed={speaking}
        aria-label={`${label}: ${t("voice.commands")}`}
      >
        {speaking ? (
          // While speaking, the icon becomes a live waveform (scaleY loop; still under
          // reduced motion), and the label says Stop.
          <span className="cs-voicewave cs-voicewave--on cs-voicewave--btn" aria-hidden="true" data-listen-wave="on">
            <span className="cs-voicewave__bar" />
            <span className="cs-voicewave__bar" />
            <span className="cs-voicewave__bar" />
            <span className="cs-voicewave__bar" />
          </span>
        ) : (
          <Volume2 aria-hidden="true" focusable="false" size={16} />
        )}
        <span>{label}</span>
      </Button>

      {message ? (
        <p className="cs-cardlisten__msg" role="status" id={`${id}-voice-message`}>
          {message}
        </p>
      ) : null}

      {speaking && sentences.length > 0 ? (
        <p
          className="cs-cardlisten__readalong"
          id={`${id}-readalong`}
          lang={languageTag(lang)}
          aria-hidden="true"
        >
          {sentences.map((sentence, index) => (
            <span
              key={`${id}-sentence-${index}`}
              className={
                index === active
                  ? "cs-cardlisten__sentence cs-cardlisten__sentence--active"
                  : "cs-cardlisten__sentence"
              }
            >
              {sentence}
              {index < sentences.length - 1 ? " " : ""}
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}
