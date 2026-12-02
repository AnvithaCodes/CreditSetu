import { describe, expect, it } from "vitest";
import i18n, { LANGUAGES, translationReview } from "./i18n";

/** B13: only English is bundled; other locales load on demand and switch in one step. */
describe("lazy locales", () => {
  it("bundles English only at start-up", () => {
    expect(i18n.hasResourceBundle("en", "translation")).toBe(true);
    for (const { code } of LANGUAGES) {
      if (code !== "en" && code !== i18n.language) expect(i18n.hasResourceBundle(code, "translation")).toBe(false);
    }
  });

  it("loads a language when it is chosen, then translates in it", async () => {
    const english = i18n.t("platformNav.chat");
    await i18n.changeLanguage("ta");
    expect(i18n.hasResourceBundle("ta", "translation")).toBe(true);
    expect(i18n.language).toBe("ta");
    expect(i18n.t("platformNav.chat")).not.toBe(english);
    await i18n.changeLanguage("en");
    expect(i18n.t("platformNav.chat")).toBe(english);
  });

  it("an unknown language falls back to English instead of failing", async () => {
    await i18n.changeLanguage("xx");
    expect(i18n.t("platformNav.chat")).toBe("Regulatory chat");
    await i18n.changeLanguage("en");
  });

  it("review markers come from every locale file without loading its strings", () => {
    for (const { code } of LANGUAGES) expect(["approved", "pending"]).toContain(translationReview(code));
    expect(translationReview("en")).toBe("approved");
  });
});
