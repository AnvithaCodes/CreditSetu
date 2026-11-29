import { beforeEach, describe, expect, it } from "vitest";
import { idForToken, tokenFor } from "./tokens";

describe("applicant tokens", () => {
  beforeEach(() => localStorage.clear());

  it("is stable per applicant and opaque (not the numeric id)", () => {
    const t = tokenFor(42);
    expect(t).not.toBe("42");
    expect(tokenFor(42)).toBe(t);
    expect(tokenFor(43)).not.toBe(t);
  });

  it("round-trips token -> id and still accepts legacy numeric ids", () => {
    const t = tokenFor(7);
    expect(idForToken(t)).toBe(7);
    expect(idForToken("7")).toBe(7);
    expect(idForToken("nonexistent")).toBeNull();
  });
});
