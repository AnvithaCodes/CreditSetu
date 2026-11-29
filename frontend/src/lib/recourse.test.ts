import { describe, expect, it } from "vitest";
import { formatFeature, inNum, inr } from "../api";
import { recourseText } from "./recourse";

describe("Indian number grouping", () => {
  it("groups by lakh and crore, not by thousands", () => {
    expect(inNum(999)).toBe("999");
    expect(inNum(100000)).toBe("1,00,000");
    expect(inNum(1234567)).toBe("12,34,567");
    expect(inNum(12345678.5, 2)).toBe("1,23,45,678.50");
  });

  it("uses the same grouping for rupee amounts and large features", () => {
    expect(inr(1234567)).toBe("₹12,34,567");
    expect(formatFeature("loan_amount_requested", 1234567)).toBe("₹12,34,567");
  });
});

const CHANGE = {
  feature: "transaction_frequency" as const,
  label: "Transaction frequency",
  unit: "per month",
  current: 3,
  suggested: 15,
  cost: 1,
  plain_text: "",
};

describe("recourseText", () => {
  it("leaves a new sentence alone when it already names the feature", () => {
    const plain_text = "Route more sales through digital payments: Transaction frequency (3/mo → 15/mo).";
    expect(recourseText({ ...CHANGE, plain_text })).toBe(plain_text);
  });

  it("rewrites a legacy 'from x to y' sentence with the plain label", () => {
    const plain_text = "Increase transaction frequency: from 3 to 15.";
    expect(recourseText({ ...CHANGE, plain_text })).toBe(
      "Increase transaction frequency: Transaction frequency (3/mo → 15/mo).",
    );
  });

  it("builds the sentence when a row has no stored text", () => {
    expect(recourseText({ ...CHANGE, plain_text: "" })).toBe(
      "Transaction frequency (3/mo → 15/mo).",
    );
  });
});

describe("recourseText edge cases", () => {
  it("treats a whitespace-only sentence as missing", () => {
    expect(recourseText({ ...CHANGE, plain_text: "   " })).toBe("Transaction frequency (3/mo → 15/mo).");
  });

  it("rebuilds a legacy sentence that has no action before a colon", () => {
    expect(recourseText({ ...CHANGE, plain_text: "from 3 to 15" })).toBe("from 3 to 15: Transaction frequency (3/mo → 15/mo).");
    expect(recourseText({ ...CHANGE, plain_text: ": from 3 to 15" })).toBe("Transaction frequency (3/mo → 15/mo).");
  });

  it("falls back to the feature key when a row has no label", () => {
    expect(recourseText({ ...CHANGE, label: "", plain_text: "" })).toBe("transaction_frequency (3/mo → 15/mo).");
  });

  it("formats each feature in its own units, rupees in Indian grouping", () => {
    expect(
      recourseText({ ...CHANGE, feature: "loan_amount_requested", label: "Requested amount", current: 150000, suggested: 90000, plain_text: "" }),
    ).toBe("Requested amount (₹1,50,000 → ₹90,000).");
    expect(
      recourseText({ ...CHANGE, feature: "business_vintage_months", label: "Business age", current: 3, suggested: 12, plain_text: "Keep trading: from 3 to 12." }),
    ).toBe("Keep trading: Business age (3 mo → 12 mo).");
  });

  it("never states a probability", () => {
    const text = recourseText({ ...CHANGE, plain_text: "" });
    expect(text).not.toMatch(/\d+(\.\d+)?%/);
  });
});
