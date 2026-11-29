import { describe, expect, it } from "vitest";
import { fairnessChecks, formatDecisionTime } from "./useLandingData";
import { codeGroups, rangeText } from "../brand/PassportCard";
import { firstName, partOfDay } from "../brand/Greeting";
import type { CreditPassport } from "../api";

describe("live strip figures", () => {
  it("counts the fairness-audit claims that pass", () => {
    const row = (section: string, status: "PASS" | "FAIL") => ({ id: "x", section, statement: "", status, evidence: "" });
    expect(fairnessChecks([row("D / RQ5", "PASS"), row("D / RQ5", "FAIL"), row("B", "PASS")])).toEqual({ passing: 1, total: 2 });
    expect(fairnessChecks([row("B", "PASS")])).toBeNull();
  });

  it("words the median time to decision", () => {
    expect(formatDecisionTime(0.004)).toBe("1 min");
    expect(formatDecisionTime(0.5)).toBe("30 min");
    expect(formatDecisionTime(3.26)).toBe("3.3 h");
    expect(formatDecisionTime(Number.NaN)).toBe("—");
  });
});

describe("passport card", () => {
  const passport = {
    probability_range: { low: 0.7126, high: 0.7818, estimate: 0.7488, n: 600, confidence: 0.95 },
    verification_code: "c7850830fbf8948b00a45b240392d2b8",
  } as unknown as CreditPassport;

  it("shows the range in whole percent, never one number", () => {
    expect(rangeText(passport)).toBe("71–78%");
    expect(rangeText({ ...passport, probability_range: null })).toBeNull();
  });

  it("prints the real verification code card-number style", () => {
    expect(codeGroups(passport.verification_code)).toBe("C785 0830 FBF8 948B");
  });
});

describe("greeting", () => {
  it("greets by first name, without the title", () => {
    expect(firstName("Asha Verma")).toBe("Asha");
    expect(firstName("Dr. Meera Nair")).toBe("Meera");
    expect(firstName("Rohan")).toBe("Rohan");
  });

  it("knows the part of the day", () => {
    expect(partOfDay(new Date(2026, 0, 1, 8))).toBe("morning");
    expect(partOfDay(new Date(2026, 0, 1, 13))).toBe("afternoon");
    expect(partOfDay(new Date(2026, 0, 1, 20))).toBe("evening");
  });
});
