// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8934, #10083) A truth value and a number are one machine word, but not one value: a boolean that `+` converts is a number
// where a string takes a position. (#7351) The text of a sign alone is no number.
import { it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const BACKENDS = ["wasmgc", "linear"] as const;

it(
  "takes a converted boolean as a string position",
  () =>
    printsAsNode(
      `
function element(a) { return "gh"[+(a > 0)]; }
function character(a) { return "gh".charAt(+(a > 0)); }
function unit(a) { const i = +(a > 0); return "gh".charCodeAt(i) + "gh".charCodeAt(a - 4); }
function parameter(b) { return "gh".charAt(+b); }
print(element(5) + element(-1) + character(5) + character(-1)); print(unit(5)); print(parameter(true) + parameter(false));
`,
      BACKENDS,
    ),
  240_000,
);

it(
  "takes a converted boolean that a variable keeps as a position and as a number (#10083)",
  () =>
    printsAsNode(
      `
function twice(text, none) { const i = +!none; return text[i] + text.slice(i) + (i + 1) + text.charAt(i); }
print(twice("abc", true)); print(twice("abc", false));
`,
      BACKENDS,
    ),
  240_000,
);

it(
  "answers NaN for the number of a sign without digits (#7351)",
  () =>
    printsAsNode(
      `
const TEXTS = ["", " ", "-", "+", " - ", ".", "-.", "+.", "e", "1e", "1e+", "0x", "-0x1", "-5", "+.5", "Infinity", "-Infinity", "+Infinity", "infinity"];
for (const text of TEXTS) print(text + ": " + [Number(text), text * 1, parseFloat(text), 1 / Number(text)].join());
print(new Number("-") + 1); print(+"+");
`,
      BACKENDS,
    ),
  240_000,
);
