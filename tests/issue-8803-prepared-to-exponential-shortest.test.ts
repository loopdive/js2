// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8803 — on the Prepared standalone path, Number.prototype.toExponential() of a finite number without
// fractionDigits (§21.1.3.2 step 10) answers ToString's shortest digits in exponential notation. Each program is
// checked against node (tests/helpers/prepared-node-agreement.ts).
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8803 — toExponential() without fractionDigits agrees with node", () => {
  it.each([
    [
      "every shape of ToString's text: integers, fractions, leading and trailing zeros, its own exponent",
      `function ex(x) { return x.toExponential() + "|"; }
var out = ex(123.456) + ex(100) + ex(12300) + ex(1) + ex(0.5) + ex(0.0012) + ex(1.05) + ex(-7.25) + ex(0)
  + ex(-0) + ex(1.1e-32) + ex(1e21) + ex(1.5e-7) + ex(123456789012345680000) + ex(0.000001)
  + ex(Number.MAX_VALUE) + ex(-Number.MIN_VALUE) + ex(Number.EPSILON) + ex(2 ** 53) + ex(1e100);`,
    ],
    [
      "powers of two keep the shortest digits where re-rounding to their count would not",
      `var out = "";
for (var e = -1074; e <= 1023; e += 13) out += Math.pow(2, e).toExponential() + "|";
out += Math.pow(2, -1017).toExponential() + Math.pow(2, -1007).toExponential();`,
    ],
    [
      "an explicit undefined, an argument that may be undefined, a wrapper, and non-finite values",
      `function f(x, d) { return x.toExponential(d) + "|"; }
var te = Number.prototype.toExponential;
var out = (123.456).toExponential(undefined) + f(2.5) + f(2.5, 1) + te.call(new Number(-0.0625)) + f(NaN)
  + f(Infinity) + f(-Infinity, undefined) + te.call(42.42, void 0);`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});
