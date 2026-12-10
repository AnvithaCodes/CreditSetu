import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { Dialog, Drawer } from "../components/ui";
import { closeTopOverlay } from "./NativeBridge";

/* The Android Back button calls closeTopOverlay() before it navigates. jsdom has no layout, so
 * "on screen" (getClientRects) is stubbed: every element that isn't hidden counts as shown. */
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
    return (this.hidden ? [] : [{}]) as unknown as DOMRectList;
  });
});
afterEach(() => vi.restoreAllMocks());

function Overlays({ drawer = false, dialog = false }: { drawer?: boolean; dialog?: boolean }) {
  const [drawerOpen, setDrawerOpen] = useState(drawer);
  const [dialogOpen, setDialogOpen] = useState(dialog);
  return (
    <>
      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title="Officer menu">
        <a href="/officer/queue">Queue</a>
      </Drawer>
      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} title="Confirm">
        <p>Sure?</p>
      </Dialog>
    </>
  );
}

describe("closeTopOverlay (hardware Back)", () => {
  it("does nothing, so Back navigates, when no overlay is open", () => {
    render(<Overlays />);
    expect(closeTopOverlay()).toBe(false);
  });

  it("closes the menu drawer", () => {
    render(<Overlays drawer />);
    expect(screen.getByRole("dialog", { name: "Officer menu" })).toBeInTheDocument();
    act(() => {
      expect(closeTopOverlay()).toBe(true);
    });
    expect(screen.queryByRole("dialog", { name: "Officer menu" })).not.toBeInTheDocument();
    expect(closeTopOverlay()).toBe(false);
  });

  it("closes a dialog", () => {
    render(<Overlays dialog />);
    act(() => {
      expect(closeTopOverlay()).toBe(true);
    });
    expect(screen.queryByRole("dialog", { name: "Confirm" })).not.toBeInTheDocument();
  });

  it("ignores overlays that are not on screen", () => {
    render(<div role="dialog" hidden aria-label="Closed sheet" />);
    expect(closeTopOverlay()).toBe(false);
  });
});
