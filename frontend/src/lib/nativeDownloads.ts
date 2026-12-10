import { ensureFreshSession } from "../api";
import { apiInit, apiUrl } from "./apiUrl";
import { isNativeApp } from "./platform";

/**
 * Save a file the app made or fetched: CSV / JSONL / JSON exports, evidence attachments.
 *
 * In a browser this is an ordinary download. The Android WebView cannot download a blob, so in
 * the app the file is written to the app's cache (@capacitor/filesystem) and handed to the
 * system share sheet, which offers "Save to Files", Drive, mail, a PDF viewer and so on.
 */
export async function downloadFile(name: string, content: Blob | string, mimeType: string): Promise<void> {
  const blob = typeof content === "string" ? new Blob([content], { type: mimeType }) : content;
  if (isNativeApp()) {
    const [{ Filesystem, Directory }, { Share }] = await Promise.all([import("@capacitor/filesystem"), import("@capacitor/share")]);
    const safeName = name.replace(/[^\w.-]+/g, "_");
    const written = await Filesystem.writeFile({ path: safeName, data: await toBase64(blob), directory: Directory.Cache });
    await Share.share({ title: name, files: [written.uri], dialogTitle: name });
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A generated text file (CSV / JSONL exports). */
export function downloadTextFile(name: string, content: string, mimeType: string): Promise<void> {
  return downloadFile(name, content, mimeType);
}

/**
 * A file served by the API (an evidence attachment, the ledger export). A plain link would not
 * carry the app's bearer token, so the file is fetched with it and then saved as above.
 */
export async function downloadApiFile(path: string, name: string): Promise<void> {
  await ensureFreshSession();
  const res = await fetch(apiUrl(path), apiInit());
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* keep the status text */
    }
    throw new Error(detail);
  }
  const blob = await res.blob();
  await downloadFile(name, blob, blob.type || "application/octet-stream");
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.readAsDataURL(blob);
  });
}
