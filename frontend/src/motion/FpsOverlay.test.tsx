import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FpsOverlay } from "./FpsOverlay";

describe("FpsOverlay (dev only)", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("renders in dev with ?fps=1", () => {
    window.history.replaceState(null, "", "/home?fps=1");
    render(<FpsOverlay />);
    expect(screen.getByRole("status", { name: /Frames per second/ })).toHaveTextContent(/fps/);
  });

  it("renders nothing without ?fps=1", () => {
    const { container } = render(<FpsOverlay />);
    expect(container).toBeEmptyDOMElement();
  });
});
