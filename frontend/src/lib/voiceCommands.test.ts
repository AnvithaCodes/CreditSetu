import { describe, expect, it } from "vitest";
import { parseCommand } from "./voiceCommands";
import en from "../locales/en.json";
import hing from "../locales/hing.json";
import hi from "../locales/hi.json";
import mr from "../locales/mr.json";
import ta from "../locales/ta.json";
import te from "../locales/te.json";
import kn from "../locales/kn.json";

describe("parseCommand", () => {
  it("maps section words to a scroll target", () => {
    expect(parseCommand("open why")).toEqual({ kind: "scroll", target: "reasons" });
    expect(parseCommand("show me the reasons")).toEqual({ kind: "scroll", target: "reasons" });
    expect(parseCommand("open improve")).toEqual({ kind: "scroll", target: "goals" });
    expect(parseCommand("show consent")).toEqual({ kind: "scroll", target: "consent" });
    expect(parseCommand("go to likelihood")).toEqual({ kind: "scroll", target: "likelihood" });
  });

  it("recognises read-aloud commands in English and Indic scripts", () => {
    expect(parseCommand("read aloud")).toEqual({ kind: "read" });
    expect(parseCommand("speak the result")).toEqual({ kind: "read" });
    expect(parseCommand("ज़ोर से पढ़ें")).toEqual({ kind: "read" });
    expect(parseCommand("சத்தமாக படி")).toEqual({ kind: "read" });
  });

  it("changes language by English label, native name, or alias", () => {
    expect(parseCommand("change language to Hindi")).toEqual({ kind: "language", code: "hi" });
    expect(parseCommand("हिन्दी")).toEqual({ kind: "language", code: "hi" });
    expect(parseCommand("switch to Tamil")).toEqual({ kind: "language", code: "ta" });
    expect(parseCommand("Hinglish")).toEqual({ kind: "language", code: "hing" });
  });

  it("keeps the longest language alias (Hinglish is not Hindi)", () => {
    expect(parseCommand("hinglish please")).toEqual({ kind: "language", code: "hing" });
  });

  it("returns help and unknown intents", () => {
    expect(parseCommand("help")).toEqual({ kind: "help" });
    expect(parseCommand("make me a sandwich")).toEqual({
      kind: "unknown",
      text: "make me a sandwich",
    });
  });
});

describe("commands in every UI language", () => {
  const locales = { en, hing, hi, mr, ta, te, kn };

  it("each locale's own hint buttons parse to the command they name", () => {
    for (const [code, locale] of Object.entries(locales)) {
      expect(parseCommand(locale.voice.hintOpenWhy), `${code} hintOpenWhy`).toEqual({ kind: "scroll", target: "reasons" });
      expect(parseCommand(locale.voice.hintOpenImprove), `${code} hintOpenImprove`).toEqual({ kind: "scroll", target: "goals" });
      expect(parseCommand(locale.voice.hintRead), `${code} hintRead`).toEqual({ kind: "read" });
    }
  });

  it("understands what browser speech recognition returns in native script", () => {
    expect(parseCommand("कारण दिखाओ")).toEqual({ kind: "scroll", target: "reasons" });
    expect(parseCommand("सुधार कैसे करें")).toEqual({ kind: "scroll", target: "goals" });
    expect(parseCommand("मेरी सहमति")).toEqual({ kind: "scroll", target: "consent" });
    expect(parseCommand("मेरा परिणाम")).toEqual({ kind: "scroll", target: "likelihood" });
    expect(parseCommand("ஏன் இந்த முடிவு")).toEqual({ kind: "scroll", target: "reasons" });
    expect(parseCommand("படிகள் காட்டு")).toEqual({ kind: "scroll", target: "goals" }); // not "read"
    expect(parseCommand("ఎందుకు")).toEqual({ kind: "scroll", target: "reasons" });
    expect(parseCommand("ಒಪ್ಪಿಗೆ ತೋರಿಸಿ")).toEqual({ kind: "scroll", target: "consent" });
    expect(parseCommand("निकाल दाखवा")).toEqual({ kind: "scroll", target: "likelihood" });
  });

  it("matches nukta letters whether precomposed or combining", () => {
    // U+095D (precomposed ढ़) vs U+0922 U+093C (ढ + nukta): engines emit either.
    expect(parseCommand("पढ़ो")).toEqual({ kind: "read" });
    expect(parseCommand("पढ़ो")).toEqual({ kind: "read" });
  });

  it("ignores zero-width joiners inside words", () => {
    expect(parseCommand("ಕಾ‍ರಣ")).toEqual({ kind: "scroll", target: "reasons" });
  });

  it("switches language by names spoken in another script", () => {
    expect(parseCommand("भाषा तमिल")).toEqual({ kind: "language", code: "ta" });
    expect(parseCommand("ஆங்கிலம்")).toEqual({ kind: "language", code: "en" });
    expect(parseCommand("హిందీ లో")).toEqual({ kind: "language", code: "hi" });
  });
});
