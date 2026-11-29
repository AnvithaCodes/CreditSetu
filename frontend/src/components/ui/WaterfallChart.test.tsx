import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WaterfallChart } from "./WaterfallChart";

function mockReducedMotion(reduce: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: reduce && query.includes("reduce"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

const CONTRIBUTIONS = [
  { label: "Recharge regularity", points: 0.25 },
  { label: "Business age", points: -0.14 },
  { label: "Digital engagement", points: -0.07 },
];

describe("WaterfallChart", () => {
  beforeEach(() => mockReducedMotion(false));
  afterEach(() => vi.useRealTimers());

  it("draws baseline, signed steps in plain words, and the final value", () => {
    mockReducedMotion(true);
    const { container } = render(<WaterfallChart start={1.32} contributions={CONTRIBUTIONS} />);
    const labels = [...container.querySelectorAll(".cs-waterfall__label")].map((el) => el.textContent);
    expect(labels).toEqual([
      "Starting point (average applicant)",
      "Recharge regularity",
      "Business age",
      "Digital engagement",
      "Final result (this applicant)",
    ]);
    const values = [...container.querySelectorAll(".cs-waterfall__value")].map((el) => el.textContent);
    expect(values).toEqual(["1.32", "raises 0.25", "lowers 0.14", "lowers 0.07", "1.36"]);
    // Each step floats from where the previous one ended.
    const bars = [...container.querySelectorAll<HTMLElement>(".cs-waterfall__bar--up, .cs-waterfall__bar--down")];
    expect(bars.map((b) => b.className.includes("--up"))).toEqual([true, false, false]);
  });

  it("is ready at once under reduced motion", () => {
    mockReducedMotion(true);
    const { container } = render(<WaterfallChart contributions={CONTRIBUTIONS} />);
    const figure = container.querySelector("figure")!;
    expect(figure.dataset.waterfallReady).toBe("true");
    expect(figure.dataset.state).toBe("ready");
    expect(container.querySelector(".cs-waterfall__bar--draw")).toBeNull();
  });

  it("draws in sequentially and then signals ready", () => {
    vi.useFakeTimers();
    const { container } = render(<WaterfallChart contributions={CONTRIBUTIONS} />);
    const figure = container.querySelector("figure")!;
    expect(figure.dataset.state).toBe("running");
    const delays = [...container.querySelectorAll<HTMLElement>(".cs-waterfall__bar--draw")].map((b) =>
      b.style.getPropertyValue("--i"),
    );
    expect(delays).toEqual(["0", "1", "2", "3", "4"]);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(figure.dataset.waterfallReady).toBe("true");
  });

  it("folds a long tail into one honest 'Other factors' step", () => {
    mockReducedMotion(true);
    const many = Array.from({ length: 10 }, (_, i) => ({ label: `F${i}`, points: (i + 1) / 100 }));
    const { container } = render(<WaterfallChart contributions={many} maxSteps={4} />);
    const labels = [...container.querySelectorAll(".cs-waterfall__label")].map((el) => el.textContent);
    expect(labels).toContain("Other factors (7)");
    // Final value is unchanged by folding: 0 + sum(0.01..0.10) = 0.55.
    expect(container.querySelectorAll(".cs-waterfall__value")[5].textContent).toBe("0.55");
  });
});
