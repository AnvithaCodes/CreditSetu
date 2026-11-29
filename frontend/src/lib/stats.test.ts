import { describe, expect, it } from "vitest";
import { binContaining, estimateRange, overlapsThreshold, wilsonInterval } from "./stats";

const BINS = [
  { mean_predicted: 0.6561, observed: 0.5967, n: 600 },
  { mean_predicted: 0.7488, observed: 0.6717, n: 600 },
  { mean_predicted: 0.7543, observed: 0.7133, n: 600 },
  { mean_predicted: 0.8714, observed: 0.88, n: 600 },
];

describe("wilsonInterval", () => {
  it("matches the textbook 95% interval for a known proportion", () => {
    const [low, high] = wilsonInterval(0.5, 100);
    expect(low).toBeCloseTo(0.4038, 3);
    expect(high).toBeCloseTo(0.5962, 3);
  });

  it("narrows as the sample grows", () => {
    const small = wilsonInterval(0.75, 60);
    const large = wilsonInterval(0.75, 6000);
    expect(large[1] - large[0]).toBeLessThan(small[1] - small[0]);
  });

  it("stays inside [0, 1] at the extremes", () => {
    expect(wilsonInterval(0, 60)[0]).toBeCloseTo(0, 6);
    expect(wilsonInterval(1, 60)[1]).toBeCloseTo(1, 6);
  });

  it("degrades to the full range without a sample size", () => {
    expect(wilsonInterval(0.75, 0)).toEqual([0, 1]);
    expect(wilsonInterval(Number.NaN, 600)).toEqual([0, 1]);
  });
});

describe("binContaining", () => {
  it("picks the nearest bin to the estimate", () => {
    expect(binContaining(BINS, 0.75)?.mean_predicted).toBe(0.7488);
    expect(binContaining(BINS, 0.7541)?.mean_predicted).toBe(0.7543);
    expect(binContaining(BINS, 0.99)?.mean_predicted).toBe(0.8714);
  });

  it("returns null when the model card has no bins", () => {
    expect(binContaining([], 0.75)).toBeNull();
  });
});

describe("estimateRange", () => {
  it("reports the Wilson interval of the containing bin, never a point", () => {
    const range = estimateRange(BINS, 0.7541);
    expect(range).not.toBeNull();
    expect(range!.n).toBe(600);
    expect(range!.low).toBeLessThan(range!.estimate);
    expect(range!.high).toBeGreaterThan(range!.estimate);
    // "about 72% to 79%" style bounds: a few points wide, never exact.
    expect(Math.round(range!.low * 100)).toBe(72);
    expect(Math.round(range!.high * 100)).toBe(79);
  });

  it("is null without bins so the page can fall back to its empty state", () => {
    expect(estimateRange([], 0.75)).toBeNull();
  });
});

describe("overlapsThreshold", () => {
  it("flags an interval that touches or straddles a threshold", () => {
    expect(overlapsThreshold(0.72, 0.79, 0.7491)).toBe(true);
    expect(overlapsThreshold(0.76, 0.79, 0.7491)).toBe(false);
    expect(overlapsThreshold(0.72, 0.7491, 0.7491)).toBe(true);
  });
});
