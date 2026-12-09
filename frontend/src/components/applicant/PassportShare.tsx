import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Share2 } from "lucide-react";
import { ILLUSTRATIONS } from "../../brand/illustrations";
import { Button } from "../ui";
import { isNativeApp } from "../../lib/platform";

/**
 * Beside the passport: the booklet and a Share action. What is shared is the public
 * verification link only (band, range, model version and ledger status; no personal data).
 */
export function PassportShare({ url }: { url: string | null }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<"" | "copied" | "failed">("");

  async function share() {
    if (!url) return;
    setStatus("");
    try {
      if (isNativeApp()) {
        // The Android share sheet (WhatsApp, SMS, email...) via @capacitor/share.
        const { Share } = await import("@capacitor/share");
        await Share.share({ title: "CreditSetu Credit Passport", text: "My CreditSetu Credit Passport", url, dialogTitle: "Share your Credit Passport" });
      } else if (navigator.share) await navigator.share({ title: "CreditSetu Credit Passport", url });
      else {
        await navigator.clipboard.writeText(url);
        setStatus("copied");
      }
    } catch (cause) {
      // Closing the share sheet is a choice, not a failure.
      const message = String((cause as Error)?.message ?? "");
      if ((cause as Error)?.name !== "AbortError" && !/cancel/i.test(message)) setStatus("failed");
    }
  }

  const art = ILLUSTRATIONS.passportBooklet;
  return (
    <aside className="cs-passport-side cs-no-print">
      <img src={art.src} width={art.width} height={art.height} alt="" />
      <p>{t("verifyPage.shareNote")}</p>
      <Button variant="secondary" onClick={() => void share()} disabled={!url}>
        <Share2 aria-hidden="true" focusable="false" size={16} />
        {t("verifyPage.share")}
      </Button>
      <p role="status">
        {status === "copied" ? t("verifyPage.shareCopied") : status === "failed" ? t("verifyPage.shareFailed") : ""}
      </p>
    </aside>
  );
}
