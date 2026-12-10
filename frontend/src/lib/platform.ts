import { Capacitor } from "@capacitor/core";

/**
 * True for the VITE_NATIVE=1 build (the Android APK). Vite replaces this at build time, so the
 * desktop-only branches it guards drop out of the native bundle entirely.
 */
export const NATIVE_BUILD: boolean = import.meta.env.VITE_NATIVE === "1";

/** Running inside the Capacitor shell on a phone (not a browser tab). */
export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Token mode: the session lives in an access/refresh token pair (Keystore on Android) and goes
 * out as `Authorization: Bearer`. The native build always uses it -- a WebView at
 * https://localhost never sends the backend's SameSite=Strict cookies cross-site.
 */
export function tokenMode(): boolean {
  return NATIVE_BUILD || isNativeApp();
}
