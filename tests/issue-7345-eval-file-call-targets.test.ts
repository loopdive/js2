// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7345 — a function of a script that evaluated code, or an assignment, may replace: its callers call what the name
// holds at that time.
import { it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

/** `fmt` calls `isNeg`, as `formatIdentityFreeValue` of test262's assert.js calls `isNegativeZero`. */
const HELPERS = `function isNeg(v) { return v === 0 && 1 / v < 0; }
function fmt(v) { if (isNeg(v)) { return "-0"; } return "n"; }
print(fmt(1));
`;

it.each([
  ["an eval that does not name it", 'eval("var y = 1;");'],
  ["an eval that replaces it", 'eval("isNeg = function () { return true; };");'],
  ["an assignment beside an eval", 'isNeg = function () { return true; }; eval("var y = 1;");'],
])("%s", (_, change) => printsAsNode(`${HELPERS}${change} print(fmt(1)); print(fmt(-0));`));
