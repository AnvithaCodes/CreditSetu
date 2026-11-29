import { Volume2 } from "lucide-react";
import { languageTag, translationReview } from "../../i18n";

export interface LanguageTileProps {
  code: string;
  /** Name written in its own script. */
  native: string;
  /** English label. */
  label: string;
  selected?: boolean;
  onSelect?: (code: string) => void;
  /** Choosing the tile plays a spoken sample: show the speaker cue (decorative). */
  speaks?: boolean;
}

/** Non-English locales whose meta says "pending" carry a beta chip. */
export function LanguageTile({ code, native, label, selected = false, onSelect, speaks = false }: LanguageTileProps) {
  const beta = code !== "en" && translationReview(code) !== "approved";
  return (
    <button
      className="cs-lang"
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect?.(code)}
    >
      <span className="cs-lang__glyph" aria-hidden="true">
        {Array.from(native)[0]}
      </span>
      <span className="cs-lang__text">
        <span className="cs-lang__native" lang={languageTag(code)}>
          {native}
        </span>
        <span className="cs-lang__label">{label}</span>
        {speaks ? (
          <span className="cs-lang__speaks" aria-hidden="true">
            <Volume2 focusable="false" size={14} />
          </span>
        ) : null}
        {beta ? (
          <span className="cs-lang__beta" title="Beta translation, pending native review">
            Beta translation, pending native review
          </span>
        ) : null}
      </span>
    </button>
  );
}
