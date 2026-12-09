import { isNativeApp } from "./platform";

/**
 * Save a generated text file (CSV / JSONL exports). In a browser this is an ordinary download.
 * The Android app is applicant-only and has no export screens, but if one is ever reached there
 * the WebView cannot download a blob, so the content goes to the system share sheet instead.
 */
export async function downloadTextFile(name: string, content: string, mimeType: string): Promise<void> {
  if (isNativeApp()) {
    const { Share } = await import("@capacitor/share");
    await Share.share({ title: name, text: content, dialogTitle: name });
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
