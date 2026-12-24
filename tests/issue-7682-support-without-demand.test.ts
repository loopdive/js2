// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7682) A small function is inlined with its branches, and a branch on a constant folds. The last conversion of a
// number to a string can go with it: the program then compiles without the formatter's support.
import { expect, it } from "vitest";
import { preparedOptions, printedWithoutAborts } from "./helpers/prepared-node-agreement.js";

const options = { ...preparedOptions(), fileName: "main.ts", deferTopLevelInit: true };

it.each([
  ["alone", `if (one() > 2) console.log(String(one() + 0.5)); console.log("kept");`, "kept"],
  [
    "beside a regular expression, whose table stays",
    `if (one() > 2) console.log(String(one() + 0.5)); console.log(/k./.test("okay") ? "kept" : "lost");`,
    "kept",
  ],
  [
    "in one of two functions",
    `function never() { return one() > 2 ? String(one() + 0.5) : "none"; } console.log(never() + String(one() + 0.25));`,
    "none1.25",
  ],
])(
  "#7682 a formatter that no code calls after folding, %s",
  async (_name, body, line) => {
    expect(await printedWithoutAborts(`function one() { return 1; } ${body}`, options)).toEqual([line]);
  },
  180_000,
);
