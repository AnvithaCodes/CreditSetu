import { useState } from "react";
import { Languages } from "lucide-react";
import { preparePageTranslation } from "../../lib/browserTranslator";
import i18n, { LANGUAGES } from "../../i18n";
import { LanguageTile, Popover } from "../ui";

const KEY = "creditsetu-lang";

function stored(): string | null {
  try {
    const value = localStorage.getItem(KEY);
    return value && LANGUAGES.some((entry) => entry.code === value) ? value : null;
  } catch {
    return null;
  }
}

/** The language picker (app shell and the public landing): seven tiles in a popover. */
export function LanguageMenu({ label = "Language" }: { label?: string }) {
  const [language, setLanguage] = useState<string>(
    () => stored() ?? (LANGUAGES.some((entry) => entry.code === i18n.language) ? i18n.language : "en"),
  );

  function choose(code: string) {
    setLanguage(code);
    try {
      localStorage.setItem(KEY, code);
    } catch {
      /* storage may be unavailable in private mode */
    }
    preparePageTranslation(code);
    void i18n.changeLanguage(code);
  }

  return (
    <Popover
      label={
        <>
          <Languages aria-hidden="true" focusable="false" size={18} />
          <span className="cs-shell__label">{label}</span>
        </>
      }
      ariaLabel={label}
      title={label}
    >
      {(close) => (
        <div className="cs-lang-grid cs-shell__langs">
          {LANGUAGES.map((entry) => (
            <LanguageTile
              key={entry.code}
              code={entry.code}
              native={entry.native}
              label={entry.label}
              selected={language === entry.code}
              onSelect={(code) => {
                choose(code);
                close();
              }}
            />
          ))}
        </div>
      )}
    </Popover>
  );
}
