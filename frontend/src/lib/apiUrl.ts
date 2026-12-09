import { Capacitor } from "@capacitor/core";

const NATIVE_API_ORIGIN = "http://localhost:8000";

/**
 * Returns the correct API URL for web or native Android.
 */
export function apiUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;

  return Capacitor.isNativePlatform()
    ? `${NATIVE_API_ORIGIN}${normalized}`
    : normalized;
}

/**
 * Returns the correct WebSocket URL for web or native Android.
 */
export function apiWebSocketUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;

  if (Capacitor.isNativePlatform()) {
    return `ws://localhost:8000${normalized}`;
  }

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";

  return `${protocol}//${location.host}${normalized}`;
}
/**
 * Cookie mode for API requests. The web app calls its own origin, so "same-origin" is enough
 * and never sends the session cookie anywhere else. The Android app (Capacitor) calls the API
 * on another origin, so it needs "include".
 */
export function apiCredentials(): RequestCredentials {
  return Capacitor.isNativePlatform() ? "include" : "same-origin";
}
