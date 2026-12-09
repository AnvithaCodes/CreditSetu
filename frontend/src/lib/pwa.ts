/* Register the PWA service worker (public/sw.js) in production web builds. Not in the Android
 * app (its files are already on the device), not in development, not under automation. */
import { isNativeApp } from "./platform";

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || isNativeApp()) return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || navigator.webdriver) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
  });
}
