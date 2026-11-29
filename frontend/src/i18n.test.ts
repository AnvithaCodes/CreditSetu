import { describe, expect, it } from "vitest";
import en from "./locales/en.json";
import hi from "./locales/hi.json";
import ta from "./locales/ta.json";
import te from "./locales/te.json";
import kn from "./locales/kn.json";
import mr from "./locales/mr.json";
import hing from "./locales/hing.json";
import { LANGUAGES, translationReview } from "./i18n";

const LOCALES: Record<string, unknown> = { en, hi, ta, te, kn, mr, hing };

function flatten(obj: unknown, prefix = ""): string[] {
  if (obj === null || typeof obj !== "object") return [prefix];
  return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
    flatten(v, prefix ? `${prefix}.${k}` : k),
  );
}

function flattenEntries(obj: unknown, prefix = ""): Record<string, string> {
  if (obj === null || typeof obj !== "object") return { [prefix]: String(obj) };
  return Object.entries(obj as Record<string, unknown>).reduce<Record<string, string>>(
    (acc, [k, v]) => ({ ...acc, ...flattenEntries(v, prefix ? `${prefix}.${k}` : k) }),
    {},
  );
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((match) => match[1]).sort();
}

describe("locale completeness", () => {
  const enKeys = flatten(en).sort();
  const enEntries = flattenEntries(en);

  it("every registered language has a locale file", () => {
    for (const l of LANGUAGES) expect(LOCALES[l.code], `missing locale ${l.code}`).toBeTruthy();
  });

  // This is the CI guard: adding an English string without translating it in
  // every other locale fails the suite (and therefore the build).
  it("no locale is missing a key present in en", () => {
    for (const [code, loc] of Object.entries(LOCALES)) {
      const missing = enKeys.filter((k) => !flatten(loc).includes(k));
      expect(missing, `${code} missing keys: ${missing.slice(0, 10).join(", ")}`).toEqual([]);
    }
  });

  it("no locale has keys absent from en", () => {
    for (const [code, loc] of Object.entries(LOCALES)) {
      const extra = flatten(loc).filter((k) => !enKeys.includes(k));
      expect(extra, `${code} extra keys: ${extra.slice(0, 10).join(", ")}`).toEqual([]);
    }
  });

  it("no locale leaves a translated string empty", () => {
    for (const [code, loc] of Object.entries(LOCALES)) {
      const empty = Object.entries(flattenEntries(loc))
        .filter(([, value]) => value.trim() === "")
        .map(([key]) => key);
      expect(empty, `${code} empty values: ${empty.slice(0, 10).join(", ")}`).toEqual([]);
    }
  });

  it("every interpolation placeholder survives translation", () => {
    for (const [code, loc] of Object.entries(LOCALES)) {
      const entries = flattenEntries(loc);
      for (const [key, source] of Object.entries(enEntries)) {
        const translated = entries[key];
        if (translated === undefined) continue; // reported by the missing-key test
        expect(placeholders(translated), `${code}.${key} placeholders`).toEqual(
          placeholders(source),
        );
      }
    }
  });

  it("every locale carries a reviewed-by marker", () => {
    for (const [code, loc] of Object.entries(LOCALES)) {
      const meta = (loc as { meta?: { reviewed_by?: string } }).meta;
      expect(meta?.reviewed_by, `${code} missing meta.reviewed_by`).toBeTruthy();
    }
  });

  // Every locale carries an explicit review marker: "pending" until a native
  // speaker signs off, "approved" after. Anything else is a typo, not a state.
  it("every locale is marked translation_reviewed: pending or approved", () => {
    for (const [code, loc] of Object.entries(LOCALES)) {
      const meta = (loc as { meta?: { translation_reviewed?: string } }).meta;
      expect(["pending", "approved"], `${code} translation_reviewed`).toContain(
        meta?.translation_reviewed,
      );
    }
  });

  it("the review status comes from the locale file, and unknown codes count as pending", () => {
    for (const [code, loc] of Object.entries(LOCALES)) {
      const meta = (loc as { meta?: { translation_reviewed?: string } }).meta;
      expect(translationReview(code)).toBe(meta?.translation_reviewed === "approved" ? "approved" : "pending");
    }
    expect(translationReview("xx")).toBe("pending");
  });
});

describe("language picker", () => {
  it("shows a native name for every language", () => {
    for (const language of LANGUAGES) {
      expect(language.native.trim(), `${language.code} native name`).toBeTruthy();
    }
  });

  it("uses the language's own script for the non-Latin locales", () => {
    for (const language of LANGUAGES) {
      if (language.code === "en" || language.code === "hing") continue;
      expect(language.native, `${language.code} should not be romanised`).toMatch(/[^\u0000-\u007f]/);
    }
  });
});
