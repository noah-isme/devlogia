import { describe, expect, it } from "vitest";

import { computeLineDiff } from "../line-diff";

describe("computeLineDiff", () => {
  it("marks identical text as same with line numbers", () => {
    expect(computeLineDiff("a\nb", "a\nb")).toEqual([
      { type: "same", line: "a", lineNumFrom: 1, lineNumTo: 1 },
      { type: "same", line: "b", lineNumFrom: 2, lineNumTo: 2 },
    ]);
  });

  it("detects added lines", () => {
    expect(computeLineDiff("a\nc", "a\nb\nc")).toEqual([
      { type: "same", line: "a", lineNumFrom: 1, lineNumTo: 1 },
      { type: "add", line: "b", lineNumTo: 2 },
      { type: "same", line: "c", lineNumFrom: 2, lineNumTo: 3 },
    ]);
  });

  it("detects deleted lines", () => {
    expect(computeLineDiff("a\nb\nc", "a\nc")).toEqual([
      { type: "same", line: "a", lineNumFrom: 1, lineNumTo: 1 },
      { type: "delete", line: "b", lineNumFrom: 2 },
      { type: "same", line: "c", lineNumFrom: 3, lineNumTo: 2 },
    ]);
  });

  it("handles empty input on either side", () => {
    expect(computeLineDiff("", "")).toEqual([
      { type: "same", line: "", lineNumFrom: 1, lineNumTo: 1 },
    ]);
    expect(computeLineDiff("", "x").map((d) => d.type)).toContain("add");
    expect(computeLineDiff("x", "").map((d) => d.type)).toContain("delete");
  });
});
