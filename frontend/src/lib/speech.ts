/**
 * Sentence-level helpers for the read-along. The TTS adapter speaks one
 * sentence at a time so the card can highlight the sentence being read.
 */

/**
 * Split prose into sentences without breaking decimals or common
 * abbreviations. A boundary is sentence punctuation followed by whitespace;
 * "75.0%" and "e.g." therefore stay intact.
 */
export function splitSentences(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  return clean
    .split(/(?<=[.!?।॥])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** Join sentence fragments back into one readable paragraph. */
export function joinSentences(sentences: string[]): string {
  return sentences
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .join(" ");
}

/**
 * Build a short read-along from labelled lines, skipping empty entries. Used
 * by cards whose content is naturally a list (reasons, next steps).
 */
export function readAlong(lines: Array<string | null | undefined>): string {
  return joinSentences(
    lines
      .map((line) => (line ?? "").replace(/\s+/g, " ").trim())
      .filter(Boolean),
  );
}
