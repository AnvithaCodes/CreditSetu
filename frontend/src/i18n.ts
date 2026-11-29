import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./locales/en.json";
import hi from "./locales/hi.json";
import ta from "./locales/ta.json";
import te from "./locales/te.json";
import kn from "./locales/kn.json";
import mr from "./locales/mr.json";
import hing from "./locales/hing.json";

export const LANGUAGES = [
  { code: "en", label: "English", native: "English" },
  { code: "hing", label: "Hinglish", native: "Hinglish" },
  { code: "hi", label: "Hindi", native: "हिन्दी" },
  { code: "ta", label: "Tamil", native: "தமிழ்" },
  { code: "te", label: "Telugu", native: "తెలుగు" },
  { code: "kn", label: "Kannada", native: "ಕನ್ನಡ" },
  { code: "mr", label: "Marathi", native: "मराठी" },
] as const;
export type LangCode = (typeof LANGUAGES)[number]["code"];

/** BCP-47-ish speechRecognition / TTS lang tag for each UI locale. */
export const SPEECH_LANG: Record<LangCode, string> = {
  en: "en-IN", hing: "hi-IN", hi: "hi-IN", ta: "ta-IN", te: "te-IN", kn: "kn-IN", mr: "mr-IN",
};

/**
 * Valid BCP-47 tag for writing the locale's own name. `hing` is not a
 * registered language subtag, so Hinglish is tagged as romanised Hindi.
 */
export const LANG_TAG: Record<LangCode, string> = {
  en: "en", hing: "hi-Latn", hi: "hi", ta: "ta", te: "te", kn: "kn", mr: "mr",
};

export function languageTag(code: string): string {
  return LANG_TAG[code as LangCode] ?? code;
}

/** Prefix used to match SpeechSynthesisVoice.lang for a UI locale. */
export const VOICE_PREFIX: Record<LangCode, string> = {
  en: "en", hing: "hi", hi: "hi", ta: "ta", te: "te", kn: "kn", mr: "mr",
};

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    hing: { translation: hing },
    hi: { translation: hi },
    ta: { translation: ta },
    te: { translation: te },
    kn: { translation: kn },
    mr: { translation: mr },
  },
  lng: typeof localStorage !== "undefined" ? (localStorage.getItem("creditsetu-lang") ?? "en") : "en",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

/**
 * Keep <html lang> on the active language: screen readers and the browser's own speech pick
 * pronunciation rules from it, so Hindi text under lang="en" would be read as gibberish.
 */
function syncDocumentLanguage(code: string) {
  if (typeof document !== "undefined") document.documentElement.lang = languageTag(code);
}
syncDocumentLanguage(i18n.language);
i18n.on("languageChanged", syncDocumentLanguage);

export type ReviewStatus = "pending" | "approved";

const RESOURCES: Record<LangCode, { meta?: { translation_reviewed?: string } }> = {
  en,
  hing,
  hi,
  ta,
  te,
  kn,
  mr,
};

/**
 * Review status straight from the locale file's `meta.translation_reviewed`
 * (the single source of truth). Anything other than "approved" counts as
 * pending, so a missing marker can never make a translation look reviewed.
 */
export function translationReview(code: string): ReviewStatus {
  return RESOURCES[code as LangCode]?.meta?.translation_reviewed === "approved" ? "approved" : "pending";
}

export default i18n;
