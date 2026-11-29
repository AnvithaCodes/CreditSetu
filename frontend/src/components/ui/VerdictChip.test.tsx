import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { gapDetected, VerdictChip } from "./VerdictChip";

describe("VerdictChip", () => {
  it.each([
    ["PASS", "Verified"],
    ["FAIL", "Not verified"],
    ["MISSING", "No result"],
  ] as const)("words claim status %s as %s", (status, label) => {
    render(<VerdictChip kind="claim" status={status} />);
    expect(screen.getByRole("button")).toHaveTextContent(label);
    expect(screen.queryByText(/^(PASS|FAIL)$/)).toBeNull();
  });

  it("words fairness findings as a gap, never pass / fail", () => {
    const { rerender } = render(<VerdictChip kind="finding" gap />);
    expect(screen.getByRole("button")).toHaveTextContent("Gap detected");
    rerender(<VerdictChip kind="finding" gap={false} />);
    expect(screen.getByRole("button")).toHaveTextContent("No gap");
  });

  it("explains the difference in a tooltip on focus", () => {
    render(<VerdictChip kind="finding" gap />);
    fireEvent.focus(screen.getByRole("button"));
    expect(screen.getByRole("tooltip")).toHaveTextContent("not a pass or fail");
  });

  it("detects a gap only when the 95% interval excludes zero", () => {
    expect(gapDetected({ lo: 0.01, hi: 0.2 })).toBe(true);
    expect(gapDetected({ lo: -0.3, hi: -0.02 })).toBe(true);
    expect(gapDetected({ lo: -0.1, hi: 0.1 })).toBe(false);
  });
});
