import { describe, expect, it } from "vitest";
import type { RecourseChange } from "../api";
import {
  buildLadder,
  factorPictogram,
  LADDER_EMPTY,
  VERDICT_LABEL,
  VERDICT_SUMMARY,
  verdictFor,
  whatIfSentence,
} from "./dashboard";

const RANGE = { estimate: 0.7503, low: 0.713, high: 0.7818, n: 600 };
const THRESHOLDS = { refer: 0.7491, approve: 0.7566 };

describe("verdictFor", () => {
  it("refuses to call a range that straddles a line", () => {
    expect(verdictFor(RANGE, THRESHOLDS)).toBe("too-close");
    expect(VERDICT_LABEL["too-close"]).toBe("Too close to call, an officer will review");
  });

  it("only speaks about a range that clears a line entirely", () => {
    expect(verdictFor({ estimate: 0.9, low: 0.86, high: 0.93, n: 600 }, THRESHOLDS)).toBe(
      "above-line",
    );
    expect(verdictFor({ estimate: 0.6, low: 0.56, high: 0.64, n: 600 }, THRESHOLDS)).toBe(
      "below-line",
    );
    expect(verdictFor({ estimate: 0.752, low: 0.7501, high: 0.756, n: 600 }, THRESHOLDS)).toBe(
      "in-band",
    );
  });

  it("never invents a verdict without a range", () => {
    expect(verdictFor(null, THRESHOLDS)).toBe("unavailable");
  });

  it("summarises in one sentence with no bare percentage", () => {
    for (const summary of Object.values(VERDICT_SUMMARY)) {
      expect(summary.split(".").filter(Boolean)).toHaveLength(1);
    }
  });
});

describe("whatIfSentence", () => {
  it("describes direction only, never a number", () => {
    expect(whatIfSentence(0.03)).toBe("Your range would move a little higher.");
    expect(whatIfSentence(-0.03)).toBe("Your range would move a little lower.");
    expect(whatIfSentence(0.001)).toBe("Your range would stay about the same.");
    for (const text of [whatIfSentence(0.03), whatIfSentence(-0.03)]) {
      expect(text).not.toMatch(/\d/);
    }
  });
});

describe("buildLadder", () => {
  const features = [
    { feature: "transaction_frequency", label: "Transaction frequency", min: 2, max: 60, direction: 1 },
    { feature: "transaction_amount_stability", label: "Amount variability", min: 0.05, max: 1.5, direction: -1 },
    { feature: "loan_amount_requested", label: "Loan amount requested", min: 5000, max: 150000, direction: -1 },
  ];

  const changes: RecourseChange[] = [
    {
      feature: "transaction_frequency",
      label: "Transaction frequency",
      unit: "per month",
      current: 3,
      suggested: 15.18,
      cost: 0.2,
      plain_text: "",
    },
    {
      feature: "transaction_amount_stability",
      label: "Amount variability",
      unit: "CV",
      current: 0.7,
      suggested: 0.6637,
      cost: 0.02,
      plain_text: "",
    },
    {
      feature: "loan_amount_requested",
      label: "Loan amount requested",
      unit: "INR",
      current: 55000,
      suggested: 30000,
      cost: 0.17,
      plain_text: "",
    },
  ];

  it("keeps at most three steps and uses the approved wording", () => {
    const ladder = buildLadder(changes, features);
    expect(ladder).toHaveLength(3);
    expect(ladder[0].sentence).toContain("would improve your estimate");
    expect(ladder[0].sentence).not.toMatch(/approved|guarantee/i);
  });

  it("labels a change under 5% of the feature range as borderline", () => {
    const ladder = buildLadder(changes, features);
    expect(ladder[0].small).toBe(false);
    expect(ladder[1].small).toBe(true);
    expect(ladder[1].sentence).toContain("small change, borderline");
    expect(ladder[1].sentence).not.toContain("would improve");
    expect(ladder[2].small).toBe(false);
  });

  it("turns current vs target into a 0–1 progress value", () => {
    const ladder = buildLadder(changes, features);
    expect(ladder[0].progress).toBeCloseTo(3 / 15.18, 3);
    expect(ladder[1].progress).toBeCloseTo(0.6637 / 0.7, 3);
    expect(ladder[2].progress).toBeCloseTo(30000 / 55000, 3);
    for (const step of ladder) {
      expect(step.progress).toBeGreaterThanOrEqual(0);
      expect(step.progress).toBeLessThanOrEqual(1);
    }
  });

  it("skips steps it cannot ground in the model card", () => {
    expect(buildLadder(changes, [])).toEqual([]);
    expect(buildLadder([], features)).toEqual([]);
  });

  it("has copy for every empty reason", () => {
    expect(Object.keys(LADDER_EMPTY)).toEqual(["not-applicable", "infeasible", "none"]);
  });
});

describe("factorPictogram", () => {
  it("maps every feature to one of the five pictograms", () => {
    const allowed = ["shop", "phone-recharge", "rupee", "stock-boxes", "calendar"];
    for (const feature of [
      "transaction_frequency",
      "recharge_interval_cv",
      "loan_amount_requested",
      "inventory_turnover_sim",
      "business_vintage_months",
      "mystery_feature",
    ]) {
      expect(allowed).toContain(factorPictogram(feature));
    }
  });
});

describe("dashboard copy follows the active language", () => {
  it("re-labels verdicts, ladder sentences and slider ends after a language switch", async () => {
    const { default: i18n } = await import("../i18n");
    const { featureEnds, reasonText } = await import("./dashboard");
    try {
      await i18n.changeLanguage("hi");
      expect(VERDICT_LABEL["too-close"]).toBe("बहुत क़रीबी मामला, एक अधिकारी समीक्षा करेगा");
      expect(whatIfSentence(0.03)).toBe("आपका दायरा थोड़ा ऊपर जाएगा।");
      expect(featureEnds("loan_amount_requested")).toEqual({ left: "छोटा", right: "बड़ा" });
      expect(LADDER_EMPTY.none).toBe("इस आवेदन के लिए अभी कोई कदम उपलब्ध नहीं हैं।");
      expect(
        reasonText({ feature: "transaction_frequency", effect: "lowers", reason: "English", reason_key: null }),
      ).toBe("आप महीने में बहुत कम डिजिटल लेनदेन करते हैं");
      // A reason key the client has no translation for keeps the API's own text.
      expect(reasonText({ feature: "business_vintage_months", effect: "lowers", reason: "API text", reason_key: "reason.unknown" })).toBe("API text");
    } finally {
      await i18n.changeLanguage("en");
    }
    expect(VERDICT_LABEL["too-close"]).toBe("Too close to call, an officer will review");
  });

  it("never promises approval in any language", async () => {
    const locales = await Promise.all(
      ["en", "hing", "hi", "mr", "ta", "te", "kn"].map((code) => import(`../locales/${code}.json`)),
    );
    for (const locale of locales) {
      const ladder = (locale.default ?? locale).dash.ladderStep as string;
      expect(ladder).toContain("{{label}}");
      expect(ladder.toLowerCase()).not.toMatch(/guarantee|will be approved|पक्का|गारंटी/);
    }
  });
});
