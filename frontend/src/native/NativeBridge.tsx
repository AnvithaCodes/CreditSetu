/* Android-only glue: the hardware back button and the native splash screen. Rendered inside the
 * router by AppNative.tsx; does nothing in a browser. */
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { isNativeApp } from "../lib/platform";
import { ROLE_HOME } from "../navigation";

/** Screens where Back leaves the app instead of going back: sign-in and each role's home. */
const ROOTS = new Set(["/", "/index.html", "/login", ...Object.values(ROLE_HOME)]);

/** Anything Back should close before it navigates: dialogs, drawers (the menu drawer is a modal
 *  dialog), popovers, the command palette, the avatar / workspace menus and the review overlay. */
const OVERLAYS = '[role="dialog"], dialog[open], [role="menu"]';

/** The open overlay on top (the last one in document order), or null. */
function topOverlay(): HTMLElement | null {
  const open = Array.from(document.querySelectorAll<HTMLElement>(OVERLAYS)).filter(
    (el) => !el.hidden && el.getClientRects().length > 0,
  );
  return open[open.length - 1] ?? null;
}

/** Close the top overlay the way a keyboard user would: Escape, sent from inside it so both
 *  document listeners (Dialog, Drawer, Popover) and element handlers (menus, palette) see it. */
export function closeTopOverlay(): boolean {
  const overlay = topOverlay();
  if (!overlay) return false;
  const active = document.activeElement;
  const target = active instanceof HTMLElement && overlay.contains(active) ? active : overlay;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  return true;
}

export function NativeBridge() {
  const navigate = useNavigate();
  const location = useLocation();
  const path = useRef(location.pathname);
  path.current = location.pathname;

  useEffect(() => {
    if (!isNativeApp()) return;
    // The web splash (brand/Splash) takes over from the native one as soon as React is up.
    void import("@capacitor/splash-screen").then(({ SplashScreen }) => SplashScreen.hide()).catch(() => undefined);

    let remove: (() => void) | null = null;
    let live = true;
    void import("@capacitor/app")
      .then(async ({ App }) => {
        const handle = await App.addListener("backButton", ({ canGoBack }) => {
          // An open dialog, drawer or menu closes first.
          if (closeTopOverlay()) return;
          if (ROOTS.has(path.current) || !canGoBack) void App.exitApp();
          else navigate(-1);
        });
        if (live) remove = () => void handle.remove();
        else void handle.remove();
      })
      .catch(() => undefined);
    return () => {
      live = false;
      remove?.();
    };
  }, [navigate]);

  return null;
}
