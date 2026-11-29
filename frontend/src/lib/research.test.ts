import { describe, expect, it } from "vitest";
import { binAt, binSentence, driftQuarters, mitigation, oracleWorlds, reliabilityBins, replayRule } from "./research";

import lab from "../../tests/e2e/fixtures/research-lab.json";

// The fixture is a trimmed copy of outputs/results.json (the full run).
const RESULTS = lab as unknown as Record<string, unknown>;

describe("oracle worlds", () => {
  it("reads all four worlds from results.json with their mean gaps and first run", () => {
    const worlds = oracleWorlds(RESULTS);
    expect(worlds.map((w) => [w.id, w.expected])).toEqual([["1", "none"], ["2", "none"], ["3", "disparity"], ["4", "indirect"]]);
    const s4 = worlds[3];
    expect(s4.matchRate).toBe(0.6);
    expect(s4.mean.dp).toBeCloseTo(-0.1046, 4);
    expect(s4.first.verdict).toBe("indirect");
    expect(s4.first.rule).toEqual({ dpEod: 0.05, cal: 0.01 });
  });
});

describe("the frozen flag rule, replayed", () => {
  const worlds = oracleWorlds(RESULTS);

  it("scenario 4: DP and EOD flag, CAL is positive and certain, so indirect wins", () => {
    const steps = replayRule(worlds[3].first, worlds[3].expected);
    expect(steps.map((s) => s.fires)).toEqual([true, true, true, true, true]);
    expect(steps[0].text).toBe("|DP| = 0.106 > 0.05 and its 95% CI [−0.117, −0.097] excludes 0 (p < 0.05), so DP flags.");
    expect(steps[3].text).toMatch(/^CAL = \+0\.019 > \+0\.01 and its CI lower bound \+0\.010 > 0, so the indirect flag is raised/);
    expect(steps[4].text).toBe("Verdict: indirect (indirect takes precedence over disparity). The oracle expected “indirect”: match.");
  });

  it("scenario 1: nothing crosses the tolerance, so no flag", () => {
    const steps = replayRule(worlds[0].first, "none");
    expect(steps.map((s) => s.fires)).toEqual([false, false, false, false, false]);
    expect(steps[0].text).toMatch(/^\|DP\| = 0\.\d{3} ≤ 0\.05, so DP does not flag\.$/);
    expect(steps[4].text).toMatch(/^Verdict: none\. The oracle expected “none”: match\.$/);
  });

  it("every stored first run is reproduced by the replay", () => {
    for (const w of worlds) {
      const steps = replayRule(w.first);
      const last = steps[steps.length - 1];
      expect(last.text).toContain(`Verdict: ${w.first.verdict}`);
      expect(last.text).not.toContain("stored verdict was");
    }
  });
});

describe("mitigation trade-off", () => {
  it("reads M0/M1/M2 for scenarios 1, 3 and 4, and nothing for 2 (not run)", () => {
    expect(mitigation(RESULTS, "2")).toBeNull();
    const s3 = mitigation(RESULTS, "3")!;
    expect(s3.map((r) => r.key)).toEqual(["M0_none", "M1_group_recalibration", "M2_equal_opportunity_thresholds"]);
    // MIT-4: in scenario 3, M2 raises the default rate among approved rural applicants.
    expect(s3[2].ruralDefault.mean).toBeGreaterThan(s3[0].ruralDefault.mean);
    expect(s3[0].flagged).toBe(10);
    expect(s3[0].runs).toBe(10);
  });
});

describe("reliability scrubber", () => {
  const bins = reliabilityBins(RESULTS);
  it("uses the served calibrator's ten held-out bins, in order", () => {
    expect(bins).toHaveLength(10);
    expect(bins[0].predicted).toBeLessThan(bins[9].predicted);
  });
  it("snaps to the nearest real bin and says it in words", () => {
    const bin = binAt(bins, 0.7)!;
    expect(Math.abs(bin.predicted - 0.7)).toBeLessThanOrEqual(Math.min(...bins.map((b) => Math.abs(b.predicted - 0.7))));
    expect(binSentence({ predicted: 0.7, observed: 0.664, n: 600 })).toBe(
      "When the model said about 70%, 66.4% actually repaid: roughly 7 in 10 (n = 600).",
    );
    expect(binAt([], 0.5)).toBeNull();
  });
});

describe("drift timeline", () => {
  it("flags each quarter whose |predicted − observed| exceeds the stated limit", () => {
    const { quarters, limit } = driftQuarters(RESULTS);
    expect(limit).toBe(0.03);
    expect(quarters).toHaveLength(15);
    expect(quarters.filter((q) => q.alert).map((q) => q.quarter)).toEqual(["2024Q1", "2024Q3", "2024Q4", "2027Q2", "2027Q3"]);
    const q = quarters.find((x) => x.quarter === "2027Q2")!;
    expect(q.gap).toBeGreaterThan(0.03); // over-predicts repayment (CAL-6)
  });
  it("has no limit, and so no alerts, when the server states none", () => {
    const { quarters, limit } = driftQuarters({ ...RESULTS, monitoring: undefined });
    expect(limit).toBeNull();
    expect(quarters.some((q) => q.alert)).toBe(false);
  });
});
