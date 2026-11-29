import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DeferredQueue,
  MAX_VIEWS,
  REASON_TEMPLATES,
  VIEWS_KEY,
  ageText,
  featureDiffs,
  loadViews,
  removeView,
  scrollToRow,
  upsertView,
  virtualWindow,
  whyDiffer,
  type CompareSide,
} from "./officer";

describe("deferred actions (honest undo)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("writes nothing until the 10 s window closes", () => {
    const commit = vi.fn();
    const q = new DeferredQueue<string>(commit, 10_000);
    q.schedule("approve 9");
    vi.advanceTimersByTime(9_999);
    expect(commit).not.toHaveBeenCalled();
    expect(q.pending()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(commit).toHaveBeenCalledWith("approve 9");
    expect(q.pending()).toHaveLength(0);
  });

  it("undo inside the window drops the action for good", () => {
    const commit = vi.fn();
    const q = new DeferredQueue<string>(commit);
    const id = q.schedule("decline 3");
    expect(q.undo(id)).toBe(true);
    vi.advanceTimersByTime(20_000);
    expect(commit).not.toHaveBeenCalled();
    expect(q.undo(id)).toBe(false);
  });

  it("undoLast takes back the newest; flush commits the rest at once", () => {
    const commit = vi.fn();
    const onChange = vi.fn();
    const q = new DeferredQueue<string>(commit, 10_000, onChange);
    q.schedule("a");
    q.schedule("b");
    expect(q.undoLast()?.payload).toBe("b");
    q.flush();
    expect(commit.mock.calls).toEqual([["a"]]);
    expect(onChange).toHaveBeenCalled();
  });
});

describe("virtual rows", () => {
  it("renders only the window plus overscan, with spacers for the rest", () => {
    const w = virtualWindow(10_000, 40, 4_000, 400, 5);
    expect(w.start).toBe(95);
    expect(w.end).toBe(115);
    expect(w.padTop).toBe(95 * 40);
    expect(w.padBottom).toBe((10_000 - 115) * 40);
    expect(virtualWindow(0, 40, 0, 400)).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 });
    const end = virtualWindow(50, 40, 99_999, 400, 2);
    expect(end.end).toBe(50);
  });

  it("scrolls just enough to show a row", () => {
    expect(scrollToRow(0, 40, 400, 400)).toBe(0);
    expect(scrollToRow(12, 40, 0, 400)).toBe(13 * 40 - 400);
    expect(scrollToRow(5, 40, 0, 400)).toBe(0);
  });
});

describe("saved queue views", () => {
  it("replaces a view of the same name and keeps the newest first", () => {
    let views = upsertView([], { name: "Old refers", filter: "REFER", query: "" });
    views = upsertView(views, { name: "SIM", filter: "ALL", query: "sim-" });
    views = upsertView(views, { name: "old refers", filter: "REFER", query: "demo" });
    expect(views.map((v) => v.name)).toEqual(["old refers", "SIM"]);
    expect(removeView(views, "SIM")).toHaveLength(1);
    let many = views;
    for (let i = 0; i < 20; i += 1) many = upsertView(many, { name: `v${i}`, filter: "ALL", query: "" });
    expect(many).toHaveLength(MAX_VIEWS);
  });

  it("ignores broken storage", () => {
    expect(loadViews({ getItem: () => "{bad" })).toEqual([]);
    expect(loadViews({ getItem: () => JSON.stringify([{ name: "x", filter: "NOPE", query: "" }]) })).toEqual([]);
    const ok = [{ name: "x", filter: "REFER", query: "" }];
    expect(loadViews({ getItem: (k: string) => (k === VIEWS_KEY ? JSON.stringify(ok) : null) })).toEqual(ok);
  });
});

describe("why the decisions differ", () => {
  const a: CompareSide = {
    name: "DEMO-A",
    decision: "REFER",
    contributions: [
      { feature: "loan_amount_requested", label: "Loan amount requested", value: 200000, shap: -0.4 },
      { feature: "transaction_frequency", label: "Transaction frequency", value: 20, shap: 0.1 },
    ],
  };
  const b: CompareSide = {
    name: "DEMO-B",
    decision: "APPROVE",
    contributions: [
      { feature: "loan_amount_requested", label: "Loan amount requested", value: 50000, shap: 0.3 },
      { feature: "transaction_frequency", label: "Transaction frequency", value: 25, shap: 0.2 },
    ],
  };

  it("orders features by how differently they moved the two margins", () => {
    const diffs = featureDiffs(a, b);
    expect(diffs.map((d) => d.feature)).toEqual(["loan_amount_requested", "transaction_frequency"]);
    expect(diffs[0].delta).toBeCloseTo(0.7, 9);
  });

  it("says it in one sentence, from the two explanations only", () => {
    const sentence = whyDiffer(a, b);
    expect(sentence).toBe(
      "DEMO-A was referred and DEMO-B approved mainly because of loan amount requested (₹2,00,000 vs ₹50,000), which gave DEMO-B 0.70 more log-odds of repayment, then transaction frequency (0.10).",
    );
    expect(sentence.split(". ").length).toBe(1);
    expect(whyDiffer(a, { ...a, name: "DEMO-C" })).toMatch(/same reasons/);
    expect(whyDiffer(a, { ...b, decision: "REFER" })).toMatch(/^Both were referred; the reasons differ most on/);
  });
});

it("every action has reason templates and ages read in plain units", () => {
  for (const list of Object.values(REASON_TEMPLATES)) expect(list.length).toBeGreaterThanOrEqual(3);
  expect(ageText(0.2)).toBe("12 min");
  expect(ageText(30)).toBe("30 h");
  expect(ageText(100)).toBe("4 d");
});
