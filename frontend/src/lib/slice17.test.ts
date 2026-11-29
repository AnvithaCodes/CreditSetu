import { describe, expect, it } from "vitest";
import i18n from "../i18n";
import { SPRING } from "../motion";
import { springAt } from "../motion/spring";
import { formatDay, formatIndian, formatRupees, retention } from "./format";
import { gapPoints, tooCloseZone } from "../components/applicant/GapBridge";
import { timelineText } from "../pages/ConsentPage";
import type { TimelineItem } from "../api";

describe("springAt (the gauge needle)", () => {
  it("starts at 0, overshoots a little on the snappy spring, and settles inside the sweep", () => {
    expect(springAt(0, SPRING.snappy)).toBe(0);
    const samples = Array.from({ length: 41 }, (_, i) => springAt(i / 100, SPRING.snappy));
    const peak = Math.max(...samples);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(1.06); // a touch of overshoot, never a wobble
    expect(Math.abs(springAt(0.35, SPRING.snappy) - 1)).toBeLessThan(0.01);
  });

  it("never overshoots when critically damped", () => {
    const critical = { stiffness: 100, damping: 20 };
    for (let t = 0; t <= 1; t += 0.05) expect(springAt(t, critical)).toBeLessThanOrEqual(1);
  });
});

describe("Indian number grouping and localised dates", () => {
  it("groups lakhs and crores", () => {
    expect(formatIndian(125000)).toBe("1,25,000");
    expect(formatIndian(12345678)).toBe("1,23,45,678");
    expect(formatRupees(55000)).toBe("₹55,000");
    expect(formatIndian(Number.NaN)).toBe("—");
  });

  it("writes dates in the page language with Latin digits", () => {
    expect(formatDay("2026-11-12T16:21:12Z", "en")).toBe("12 Nov 2026");
    const hindi = formatDay("2026-11-12T16:21:12Z", "hi");
    expect(hindi).toContain("12");
    expect(hindi).toMatch(/[ऀ-ॿ]/); // Devanagari month name
    expect(hindi).not.toMatch(/[०-९]/); // but Latin digits, not Devanagari digits
  });

  it("puts retention into whole units", () => {
    expect(retention(730)).toEqual({ n: 2, unit: "years" });
    expect(retention(365)).toEqual({ n: 1, unit: "years" });
    expect(retention(2555)).toEqual({ n: 7, unit: "years" });
    expect(retention(90)).toEqual({ n: 3, unit: "months" });
  });
});

describe("gap to the approval line", () => {
  const t = { refer: 0.749, approve: 0.757 };

  it("shades every estimate whose range would touch a policy line", () => {
    const range = { estimate: 0.7, low: 0.66, high: 0.73, n: 600 };
    const [lo, hi] = tooCloseZone(range, t);
    expect(lo).toBeCloseTo(0.749 - 0.03, 6); // range reaches 0.03 above its estimate
    expect(hi).toBeCloseTo(0.757 + 0.04, 6); // and 0.04 below
  });

  it("counts whole points from the range's top to the approval line", () => {
    expect(gapPoints({ estimate: 0.7, low: 0.66, high: 0.73, n: 1 }, t)).toBe(3);
    expect(gapPoints({ estimate: 0.76, low: 0.74, high: 0.79, n: 1 }, t)).toBe(0);
  });
});

describe("timeline wording", () => {
  const t = i18n.getFixedT("en") as unknown as (k: string, o?: Record<string, unknown>) => string;
  const item = (kind: TimelineItem["kind"], detail: TimelineItem["detail"] = {}): TimelineItem => ({ at: "2026-11-12T00:00:00Z", kind, by: "you", detail });

  it("says what happened in plain words, decisions as a direction only", () => {
    expect(timelineText(item("access", { what: "reasons" }), t)).toBe("An officer viewed your reasons");
    expect(timelineText(item("decision", { decision: "REFER" }), t)).toBe("The model recorded a decision: sent to an officer for review");
    expect(timelineText(item("consent", { decision: false, human_review: true, research: false }), t)).toBe(
      "You updated your consent: data for decisions off, human review on, research off",
    );
    expect(timelineText(item("review_request"), t)).toBe("You asked for a person to review your decision");
    for (const kind of ["submitted", "decision", "override", "consent", "review_request", "access"] as const) {
      expect(timelineText(item(kind, { decision: "APPROVE" }), t)).not.toMatch(/\d+(\.\d+)?%/);
    }
  });
});
