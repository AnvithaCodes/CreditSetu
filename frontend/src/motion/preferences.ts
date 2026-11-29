import { MotionGlobalConfig } from "framer-motion";
import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Reduced motion has three sources, combined into ONE answer every motion consumer reads:
 *
 *   1. the OS setting  `prefers-reduced-motion: reduce`
 *   2. the in-app "Reduce motion" switch in the Accessibility popover (localStorage)
 *   3. `?motion=off` in the URL -- deterministic Playwright snapshots; kept for the tab's
 *      session (sessionStorage) so client-side navigation stays still too
 *
 * installMotionPreferences() mirrors the answer onto <html data-motion="reduce">, which
 * tokens.css (all durations -> 0ms) and src/motion/motion.css (transitions and animation
 * loops off) key off; MotionProvider maps it onto Framer Motion's MotionConfig.
 * Reduced motion means instant state changes and no loops.
 */

const QUERY = "(prefers-reduced-motion: reduce)";
const APP_KEY = "creditsetu-reduce-motion";
const URL_KEY = "creditsetu-motion-off";

const listeners = new Set<() => void>();
let appSetting = readAppSetting();
let urlOff = readUrlOff();

function safeStorage(kind: "local" | "session"): Storage | null {
  try {
    return typeof window === "undefined" ? null : kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function readAppSetting(): boolean {
  return safeStorage("local")?.getItem(APP_KEY) === "1";
}

function readUrlOff(): boolean {
  if (typeof window === "undefined") return false;
  const param = new URLSearchParams(window.location.search).get("motion");
  const session = safeStorage("session");
  if (param === "off") session?.setItem(URL_KEY, "1");
  if (param === "on") session?.removeItem(URL_KEY);
  return session?.getItem(URL_KEY) === "1";
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(QUERY).matches
    : false;
}

/** The combined answer (OS setting OR in-app switch OR ?motion=off). */
export function isMotionReduced(): boolean {
  return prefersReducedMotion() || appSetting || urlOff;
}

function emit() {
  const reduced = isMotionReduced();
  // Every Framer animation becomes an instant change -- opacity too, and elements already
  // on screen (MotionConfig reducedMotion only replaced transform keys, read at mount).
  MotionGlobalConfig.skipAnimations = reduced;
  if (typeof document !== "undefined") {
    if (reduced) document.documentElement.dataset.motion = "reduce";
    else delete document.documentElement.dataset.motion;
  }
  for (const listener of listeners) listener();
}

// Apply before React renders anything, so the very first paint is already still (CSS
// shimmer included) -- installMotionPreferences later only adds the listeners.
if (typeof window !== "undefined") emit();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Turn the in-app "Reduce motion" switch on or off (persisted). */
export function setAppReduceMotion(on: boolean) {
  appSetting = on;
  const storage = safeStorage("local");
  if (on) storage?.setItem(APP_KEY, "1");
  else storage?.removeItem(APP_KEY);
  emit();
}

/** The in-app switch alone (what the Accessibility popover shows). */
export function useAppReduceMotion(): boolean {
  return useSyncExternalStore(subscribe, () => appSetting, () => false);
}

/** True when motion must be reduced, from any of the three sources. Live. */
export function useReducedMotionSafe(): boolean {
  return useSyncExternalStore(subscribe, isMotionReduced, () => false);
}

/** @deprecated name kept for existing callers -- same as useReducedMotionSafe. */
export const useReducedMotion = useReducedMotionSafe;

/** Wire the OS media query and cross-tab storage into the store; returns a disposer. */
export function installMotionPreferences(): () => void {
  urlOff = readUrlOff();
  appSetting = readAppSetting();
  const media = typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null;
  const onStorage = (event: StorageEvent) => {
    if (event.key === APP_KEY) {
      appSetting = event.newValue === "1";
      emit();
    }
  };
  media?.addEventListener?.("change", emit);
  window.addEventListener("storage", onStorage);
  emit();
  return () => {
    media?.removeEventListener?.("change", emit);
    window.removeEventListener("storage", onStorage);
  };
}

/** True while the tab is visible. */
export function useTabVisible(): boolean {
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden",
  );
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

/** @deprecated name kept for existing callers -- same as useTabVisible. */
export const usePageVisible = useTabVisible;

/**
 * Pause every CSS animation while the tab is hidden: toggles `data-motion-paused` on
 * <html>, which base.css turns into `animation-play-state: paused`. Framer Motion runs on
 * requestAnimationFrame, which browsers already stop in hidden tabs.
 */
export function installMotionPause(): () => void {
  const sync = () => {
    if (document.visibilityState === "hidden") document.documentElement.dataset.motionPaused = "";
    else delete document.documentElement.dataset.motionPaused;
  };
  sync();
  document.addEventListener("visibilitychange", sync);
  return () => document.removeEventListener("visibilitychange", sync);
}
