/* Android-only glue: the hardware back button and the native splash screen. Rendered inside the
 * router by AppNative.tsx; does nothing in a browser. */
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { isNativeApp } from "../lib/platform";

/** Screens where Back leaves the app instead of going back (the roots of the app). */
const ROOTS = new Set(["/", "/login", "/home"]);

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
          // An open dialog or sheet closes first (they listen for Escape).
          const dialog = document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]');
          if (dialog) {
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            return;
          }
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
