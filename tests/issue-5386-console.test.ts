// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { printedLines } from "./helpers/both-answers.js";

describe("#5386: console preserves values from conditional object aliases", () => {
  it.each([
    ["the exact top-level reproduction", `const b = true ? a : { x: "" }; b.x = "x"; console.log(a.x + 1);`, ["x1"]],
    [
      "an intermediate module variable",
      `const b = true ? a : { x: "" }; b.x = "x"; const result = a.x + 1; console.log(result);`,
      ["x1"],
    ],
    [
      "an unselected numeric object and ordinary console arguments",
      `const b = false ? a : { x: "" }; b.x = "x"; console.log(a.x + 1); console.log(true); console.log("ok");`,
      ["2", "true", "ok"],
    ],
  ])("%s", async (_title, body, lines) => {
    expect(await printedLines(`const a = { x: 1 };\n${body}`)).toEqual(lines);
  });
});
