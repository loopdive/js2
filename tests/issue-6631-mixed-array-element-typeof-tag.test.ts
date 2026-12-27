// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { textsOf } from "./helpers/program-on-package.js";

const TEXTS = [
  ['typeof ["x", 1976][1]', "number"],
  ['typeof [1976, "x"][0]', "number"],
  ['typeof [1976, "x"][1]', "string"],
  ['typeof ["x", true][1]', "boolean"],
  ['typeof ["x", "y"][1]', "string"],
  ["typeof [1, 2][1]", "number"],
  ["typeof row[1]", "number"],
  ["row[1]", "1976"],
  ['typeof row[1] === "number"', "true"],
  ["typeof restOf([row])", "number"],
] as const;

const DECLARATIONS = `
  const row = ["x", 1976];
  function restOf(rows) {
    for (const [first, ...rest] of rows) return rest[0];
  }`;

describe("#6631 — the elements of an array literal of several types", () => {
  it("keep their own type and value", async () => {
    const expressions = TEXTS.map(([expression]) => expression);
    const answers = await textsOf(expressions, DECLARATIONS);
    expect(expressions.map((expression, index) => [expression, answers[index]])).toEqual(TEXTS);
  });
});
