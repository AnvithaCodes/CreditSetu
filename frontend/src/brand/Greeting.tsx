import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { Role } from "../auth";
import { Button } from "../components/ui";
import { SetuMark } from "../design/logo";
import type { LangCode } from "../i18n";
import { getTTS } from "../lib/tts";
import { AnimatePresence, m, MOTION, presets } from "../motion";
import { AuroraBackdrop } from "./AuroraBackdrop";

export const GREET_KEY = "creditsetu-greet";
export const GREET_VOICE_KEY = "creditsetu-greet-voice";

/** Ask for a greeting on the next screen (set by the role picker as it signs in). */
export function requestGreeting(): void {
  try {
    sessionStorage.setItem(GREET_KEY, "1");
  } catch {
    /* no storage: no greeting, nothing breaks */
  }
}

/** Take the pending greeting request, if any (one greeting per sign-in). */
export function takeGreeting(): boolean {
  try {
    const pending = sessionStorage.getItem(GREET_KEY) === "1";
    sessionStorage.removeItem(GREET_KEY);
    return pending;
  } catch {
    return false;
  }
}

/** Spoken greeting is on unless the person switched it off on the role picker. */
export function greetingVoiceOn(): boolean {
  try {
    return localStorage.getItem(GREET_VOICE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setGreetingVoice(on: boolean): void {
  try {
    localStorage.setItem(GREET_VOICE_KEY, on ? "on" : "off");
  } catch {
    /* ignore */
  }
}

/** "Dr. Meera Nair" -> "Meera": greet by first name. */
export function firstName(name: string): string {
  return name.replace(/^(Dr|Mr|Ms|Mrs|Prof)\.?\s+/i, "").split(/\s+/)[0] || name;
}

/** Morning before 12, afternoon before 17, evening after. */
export function partOfDay(date = new Date()): "morning" | "afternoon" | "evening" {
  const h = date.getHours();
  return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}

const READ_MS = 4200; // how long the greeting stays when nothing is spoken
const AFTER_SPEECH_MS = 700;

/**
 * After sign-in: a glass welcome in the person's language ("नमस्ते, Asha"), one line from the
 * API about their workspace (officers: applications waiting; researchers: claims verified),
 * spoken aloud with the same voice the cards use (device voice, else the CreditSetu server
 * voice). It leaves by itself when the speech ends, or on Continue / Escape. Speech can be
 * switched off on the role picker; nothing autoplays without that sign-in click first.
 */
export function Greeting({ name, role, onDone }: { name: string; role: Role; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const lang = (i18n.language as LangCode) ?? "en";
  const hello = t(`greeting.${partOfDay()}`, { name: firstName(name) });

  // One real figure for the role, or a plain line if the API does not answer in time.
  useEffect(() => {
    let alive = true;
    const settle = (text: string) => alive && setLine(text);
    const fallback = window.setTimeout(() => settle(t(`greeting.${role}Generic`)), 1500);
    const done = () => window.clearTimeout(fallback);
    if (role === "officer") {
      api.portfolioSummary().then(
        (s) => {
          done();
          settle(s.pending_refers > 0 ? t("greeting.officer", { count: s.pending_refers }) : t("greeting.officerNone"));
        },
        () => undefined,
      );
    } else if (role === "researcher") {
      api.claims().then(
        (res) => {
          done();
          const pass = res.claims.filter((c) => c.status === "PASS").length;
          settle(t("greeting.researcher", { pass, total: res.claims.length }));
        },
        () => undefined,
      );
    } else {
      done();
      settle(t("greeting.applicant"));
    }
    return () => {
      alive = false;
      window.clearTimeout(fallback);
    };
  }, [role, t]);

  // Speak once the line is known; leave when done (or after a reading pause).
  useEffect(() => {
    if (line === null) return;
    let alive = true;
    let timer = 0;
    const leaveIn = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => alive && setOpen(false), ms);
    };
    const tts = getTTS();
    if (!greetingVoiceOn()) {
      leaveIn(READ_MS);
    } else {
      void tts.routeFor(lang).then((route) => {
        if (!alive) return;
        if (!route) {
          leaveIn(READ_MS);
          return;
        }
        setSpeaking(true);
        tts
          .speakSentences([`${hello}.`, line], lang)
          .catch(() => undefined)
          .finally(() => {
            if (!alive) return;
            setSpeaking(false);
            leaveIn(AFTER_SPEECH_MS);
          });
        // Never hold the person here if speech stalls.
        window.setTimeout(() => alive && setOpen(false), 12000);
      });
    }
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [line, hello, lang]);

  useEffect(() => {
    button.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function close() {
    getTTS().cancel();
    setOpen(false);
  }

  return (
    <AnimatePresence
      onExitComplete={() => {
        getTTS().cancel();
        onDone();
      }}
    >
      {open ? (
        <m.div
          className="cs-greeting"
          role="dialog"
          aria-modal="true"
          aria-labelledby="greeting-hello"
          aria-describedby="greeting-line"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: MOTION.base / 1000, ease: presets.ease.out }}
        >
          <AuroraBackdrop />
          <m.div
            className="cs-greeting__panel cs-glass"
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: (MOTION.slow - 20) / 1000, ease: presets.ease.out }}
          >
            <SetuMark size={56} variant="dark" title="CreditSetu" />
            <p className="cs-greeting__welcome">{t("greeting.welcome")}</p>
            <h1 className="cs-greeting__hello" id="greeting-hello" lang={i18n.language === "hing" ? "hi-Latn" : i18n.language}>
              {hello}
            </h1>
            <p className="cs-greeting__line" id="greeting-line">
              {line ?? " "}
            </p>
            <div className="cs-greeting__foot">
              {greetingVoiceOn() ? (
                <span className={`cs-voicewave ${speaking ? "cs-voicewave--on" : ""}`.trim()} aria-hidden="true">
                  <span className="cs-voicewave__bar" />
                  <span className="cs-voicewave__bar" />
                  <span className="cs-voicewave__bar" />
                  <span className="cs-voicewave__bar" />
                  <span className="cs-voicewave__bar" />
                </span>
              ) : null}
              <span className="cs-sr-only" role="status">
                {speaking ? t("greeting.speaking") : ""}
              </span>
              <Button ref={button} onClick={close}>
                {t("greeting.continue")}
              </Button>
            </div>
          </m.div>
        </m.div>
      ) : null}
    </AnimatePresence>
  );
}
