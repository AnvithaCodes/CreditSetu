import i18n, { type BackendModule } from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./locales/en.json";
import localeMeta from "virtual:locale-meta";

/**
 * English (the fallback) ships in the main bundle; every other locale is its own chunk,
 * fetched the first time that language is chosen. Six unused locales were ~75 KB gzip of the
 * initial JavaScript that every visitor parsed. `i18n.changeLanguage(code)` resolves only once
 * the locale has arrived, so the UI switches in one step.
 */
const LOCALE_LOADERS = import.meta.glob<{ default: Record<string, unknown> }>(
  ["./locales/*.json", "!./locales/en.json"],
);
// Only each file's `meta` (the translation-review marker) is bundled eagerly (vite.config.ts).
const LOCALE_META = localeMeta as Record<string, { translation_reviewed?: string } | null>;

const lazyLocales: BackendModule = {
  type: "backend",
  init() {},
  read(language, _namespace, callback) {
    const load = LOCALE_LOADERS[`./locales/${language}.json`];
    if (!load) return callback(null, {});              // unknown code: fall back to English
    load().then((mod) => callback(null, mod.default), (error: Error) => callback(error, false));
  },
};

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

i18n.use(lazyLocales).use(initReactI18next).init({
  resources: { en: { translation: en } },
  partialBundledLanguages: true,                       // English bundled, the rest via lazyLocales
  lng: typeof localStorage !== "undefined" ? (localStorage.getItem("creditsetu-lang") ?? "en") : "en",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
  // Render with English until a chosen locale arrives, then re-render (no Suspense fallback).
  react: { useSuspense: false, bindI18n: "languageChanged loaded" },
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

/**
 * Review status straight from the locale file's `meta.translation_reviewed`
 * (the single source of truth). Anything other than "approved" counts as
 * pending, so a missing marker can never make a translation look reviewed.
 */
export function translationReview(code: string): ReviewStatus {
  return LOCALE_META[code]?.translation_reviewed === "approved" ? "approved" : "pending";
}

export default i18n;
