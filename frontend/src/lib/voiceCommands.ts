/**
 * Tiny, deterministic parser for the applicant voice/typed command box.
 *
 * SpeechRecognition gives us prose, so the parser is intentionally forgiving:
 * it looks for a language name, then a read intent, then a section keyword.
 * Keeping it pure makes it easy to unit-test without a microphone.
 */
import { LANGUAGES, type LangCode } from "../i18n";

export type VoiceTarget = "likelihood" | "reasons" | "goals" | "consent";

export type VoiceCommand =
  | { kind: "scroll"; target: VoiceTarget }
  | { kind: "read" }
  | { kind: "language"; code: LangCode }
  | { kind: "help" }
  | { kind: "unknown"; text: string };

const LANGUAGE_ALIASES: Record<string, LangCode> = {
  english: "en",
  angrezi: "en",
  angreji: "en",
  अंग्रेज़ी: "en",
  अंग्रेजी: "en",
  इंग्लिश: "en",
  ஆங்கிலம்: "en",
  ఇంగ్లీష్: "en",
  ಇಂಗ್ಲಿಷ್: "en",
  hinglish: "hing",
  हिंग्लिश: "hing",
  hindi: "hi",
  हिन्दी: "hi",
  हिंदी: "hi",
  இந்தி: "hi",
  హిందీ: "hi",
  ಹಿಂದಿ: "hi",
  tamil: "ta",
  தமிழ்: "ta",
  तमिल: "ta",
  telugu: "te",
  తెలుగు: "te",
  तेलुगु: "te",
  kannada: "kn",
  ಕನ್ನಡ: "kn",
  कन्नड़: "kn",
  कन्नड: "kn",
  marathi: "mr",
  मराठी: "mr",
};

for (const language of LANGUAGES) {
  LANGUAGE_ALIASES[language.label.toLowerCase()] = language.code;
  LANGUAGE_ALIASES[language.native.toLowerCase()] = language.code;
}

/** Text compared in one Unicode form: speech engines and keyboards disagree on nukta forms. */
const nfc = (word: string) => word.normalize("NFC").toLowerCase();

/**
 * Section words in every UI language: English, romanised Hindi, and each native script.
 * Browser speech recognition returns native script (e.g. "कारण खोलो"), so English-only
 * keywords would miss exactly the people who speak to the page. Each locale's hint buttons
 * (voice.hintOpenWhy / hintOpenImprove) use one of these words.
 */
const SECTION_WORDS: Array<{ target: VoiceTarget; words: string[] }> = ([
  {
    target: "reasons",
    words: [
      "why", "reason", "reasons", "explain", "explanation", "kyun", "kyon", "karan", "kaaran", "wajah",
      "कारण", "क्यों", "वजह", "காரணம்", "ஏன்", "కారణ", "ఎందుకు", "ಕಾರಣ", "ಏಕೆ", "ಯಾಕೆ",
    ],
  },
  {
    target: "goals",
    words: [
      "improve", "goal", "goals", "path", "approval", "steps", "sudhar", "kadam", "behtar",
      "सुधार", "कदम", "लक्ष्य", "पावल", "மேம்பா", "மேம்படு", "படிகள்", "మెరుగు", "దశ", "ಸುಧಾರ", "ಹಂತ",
    ],
  },
  {
    target: "consent",
    words: [
      "consent", "data", "privacy", "permission", "sahmati",
      "सहमति", "संमती", "गोपनीयता", "डेटा", "ஒப்புதல்", "தரவு", "సమ్మతి", "డేటా", "ಒಪ್ಪಿಗೆ", "ಡೇಟಾ",
    ],
  },
  {
    target: "likelihood",
    words: [
      "likelihood", "result", "results", "score", "range", "home", "parinaam", "natija", "sambhavna",
      "परिणाम", "नतीजा", "संभावना", "निकाल", "शक्यता", "முடிவு", "வாய்ப்பு", "ఫలిత", "అవకాశ", "ಫಲಿತಾಂಶ", "ಸಾಧ್ಯತೆ",
    ],
  },
] satisfies Array<{ target: VoiceTarget; words: string[] }>).map((section) => ({ ...section, words: section.words.map(nfc) }));

const pattern = (words: string[]) => new RegExp(`(${words.map(nfc).join("|")})`);

// Tamil "read" is படிக்க/வாசி, never bare படி: that is also the stem of படிகள் ("steps").
const READ_WORDS = pattern([
  "read", "speak", "listen", "aloud", "out loud", "padh", "padhein", "padho", "bol", "sunao",
  "पढ़", "पढ", "सुन", "बोल", "வாசி", "படிக்க", "சத்தம", "கேள்", "చదవ", "చదువు", "విను", "ಓದಿ", "ಓದು", "ಕೇಳ", "वाचा", "वाचून",
]);
const HELP_WORDS = pattern(["help", "madad", "मदद", "உதவி", "సహాయ", "ಸಹಾಯ", "मदत"]);

function normalise(input: string): string {
  return input
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u200c\u200d]/g, "") // ZWNJ/ZWJ shape conjuncts; they are not word breaks
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findLanguage(text: string): LangCode | null {
  // Longest aliases first so "hinglish" wins over "hindi".
  const aliases = Object.keys(LANGUAGE_ALIASES).sort((a, b) => b.length - a.length);
  for (const alias of aliases) {
    if (alias.length < 2) continue;
    if (text === alias || text.includes(` ${alias} `) || text.startsWith(`${alias} `) || text.endsWith(` ${alias}`)) {
      return LANGUAGE_ALIASES[alias];
    }
  }
  return null;
}

export function parseCommand(input: string): VoiceCommand {
  const text = normalise(input);
  if (!text) return { kind: "unknown", text: input };

  const language = findLanguage(text);
  if (language) return { kind: "language", code: language };

  if (READ_WORDS.test(text)) return { kind: "read" };
  if (HELP_WORDS.test(text)) return { kind: "help" };

  for (const section of SECTION_WORDS) {
    if (section.words.some((word) => text.includes(word))) {
      return { kind: "scroll", target: section.target };
    }
  }

  return { kind: "unknown", text: input };
}
