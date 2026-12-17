import { describe, expect, it } from "vitest";
import { timeline } from "./Workflow";
import { reading } from "./Finance";

describe("workflow activity timeline", () => {
  it("names who did what on which task, and folds runs of layout moves into one line", () => {
    const lines = timeline([
      { version: 9, op: "comment", actor_name: "Meera Nair, Loan officer", task_title: "3a. Field visit" },
      { version: 8, op: "layout" }, { version: 7, op: "layout" }, { version: 6, op: "layout" },
      { version: 5, op: "update_task", actor_name: "Vikram Rao, Compliance officer" },
      { version: 4, op: "layout" },
    ]);
    expect(lines.map(l => l.text)).toEqual([
      "Comment · 3a. Field visit · Meera Nair, Loan officer · rev 9",
      "Graph layout rearranged · revs 6–8",
      "Update task · Vikram Rao, Compliance officer · rev 5",
      "Graph layout rearranged · rev 4",
    ]);
  });
});

describe("planning lab decision rule", () => {
  it("reads the normal and stressed cash after the instalment", () => {
    expect(reading(4000, 1500)).toMatch(/covers the instalment in a normal month and in the stressed month/);
    expect(reading(4000, -6000)).toMatch(/only if nothing goes wrong/);
    expect(reading(-500, -9000)).toMatch(/not affordable/);
  });
});
