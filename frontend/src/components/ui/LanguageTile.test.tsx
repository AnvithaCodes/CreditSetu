import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LANGUAGES, translationReview } from "../../i18n";
import { LanguageTile } from "./LanguageTile";

describe("LanguageTile", () => {
  it.each(LANGUAGES.filter((l) => l.code !== "en"))(
    "$label shows the beta chip exactly while its locale file says pending",
    ({ code, native, label }) => {
      render(<LanguageTile code={code} native={native} label={label} />);
      const chip = screen.queryByText("Beta translation, pending native review");
      if (translationReview(code) === "pending") expect(chip).toBeInTheDocument();
      else expect(chip).toBeNull();
    },
  );

  it("English, the reviewed source language, has no beta chip", () => {
    render(<LanguageTile code="en" native="English" label="English" />);
    expect(screen.queryByText(/Beta translation/)).toBeNull();
  });
});
