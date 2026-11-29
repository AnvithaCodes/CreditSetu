import { describe, expect, it } from "vitest";
import { joinSentences, readAlong, splitSentences } from "./speech";

describe("splitSentences", () => {
  it("splits prose on sentence punctuation", () => {
    expect(splitSentences("Your range is stable. An officer will review it!")).toEqual([
      "Your range is stable.",
      "An officer will review it!",
    ]);
  });

  it("keeps decimals intact", () => {
    expect(splitSentences("The estimate is 75.0% today. That is a range.")).toEqual([
      "The estimate is 75.0% today.",
      "That is a range.",
    ]);
  });

  it("understands the Devanagari danda", () => {
    expect(splitSentences("आपकी सीमा स्थिर है। अधिकारी देखेंगे।")).toEqual([
      "आपकी सीमा स्थिर है।",
      "अधिकारी देखेंगे।",
    ]);
  });

  it("returns one sentence when there is no terminator", () => {
    expect(splitSentences("3 of 4 sources used")).toEqual(["3 of 4 sources used"]);
    expect(splitSentences("   ")).toEqual([]);
  });
});

describe("readAlong", () => {
  it("skips empty lines and normalises whitespace", () => {
    expect(readAlong(["Helping.", "", null, "  Transaction   frequency  "])).toBe(
      "Helping. Transaction frequency",
    );
  });

  it("joins sentence fragments", () => {
    expect(joinSentences(["One.", "Two."])).toBe("One. Two.");
  });
});
