import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DemoStatus } from "../../demo/offline";
import { SyntheticStrip } from "./SyntheticStrip";

const status: DemoStatus = { api: "online", fixtures: false, demoMode: true, readOnly: true, recordedAt: null, wakingSince: null };
vi.mock("../../demo/offline", () => ({
  getDemoStatus: () => status,
  subscribeDemoStatus: () => () => undefined,
}));

describe("SyntheticStrip", () => {
  it("shows no demo-data badge while the server answers", () => {
    render(<SyntheticStrip>Demo: synthetic data</SyntheticStrip>);
    expect(screen.getByRole("note")).toHaveTextContent("Demo: synthetic data");
    expect(document.querySelector(".cs-offline")).toBeNull();
  });

  it("docks the demo-data badge in the strip on the bundled fixtures", () => {
    Object.assign(status, { api: "offline", fixtures: true, recordedAt: "2026-11-27T10:00:00Z" });
    render(<SyntheticStrip>Demo: synthetic data</SyntheticStrip>);
    const note = screen.getByRole("note");
    expect(note).toHaveClass("cs-synthetic--offline");
    const badge = note.querySelector(".cs-offline--docked");
    expect(badge).toHaveTextContent("Demo data");
    expect(badge).toHaveAttribute("title", expect.stringContaining("recorded 2026-11-27"));
  });
});
